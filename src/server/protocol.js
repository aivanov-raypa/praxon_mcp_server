import { z } from 'zod';
import { editSchema } from '../engine/blocks.js';
import { SF_ID } from '../lib/salesforce.js';

/**
 * App -> server messages. See docs/protocol.md.
 * requestId is optional: if the app sends it, the server repeats it in the responses of that turn.
 */
const sessionId = z.string().min(8).max(100);

export const clientMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('user_text'),
    sessionId,
    text: z.string().trim().min(1).max(2000),
    requestId: z.string().max(64).optional(),
    /** The app can play server audio in this format. */
    audio: z.literal('mp3').optional(),
    /** Screen the user is speaking from: an open pull request. Repeated in every message while it stays open. */
    contexto: z.object({ tipo: z.literal('pr'), runId: z.string().min(1).max(64) }).optional(),
  }),
  z.object({
    type: z.literal('confirm'),
    sessionId,
    actionId: z.string().min(1).max(100),
    accepted: z.boolean(),
    /** Changes made to the proposal before confirming it (text of a draft, lines taken out). Only allowed for tools that declare it. */
    edicion: editSchema.optional(),
  }),
  z.object({
    type: z.literal('cancel'),
    sessionId,
  }),
  // Dictation: the app sends PCM audio (16 kHz, 16 bits, mono) in binary messages between stt_start and stt_stop.
  z.object({ type: z.literal('stt_start') }),
  z.object({ type: z.literal('stt_stop') }), // finishes and delivers what has been said so far
  z.object({ type: z.literal('stt_cancel') }), // discards the dictation without delivering anything
  // The app's own phrases ("No te he entendido…", notices): the server synthesizes them with the ElevenLabs voice.
  z.object({ type: z.literal('speak'), id: z.string().min(1).max(64), text: z.string().trim().min(1).max(300) }),
  // Proposals from the automatic review (they do not belong to any conversation: they carry no sessionId).
  z.object({ type: z.literal('proposals_list') }),
  z.object({ type: z.literal('proposals_run') }),
  // Resolve a ticket's whole proposal: `aprobar` are the checked actions; the rest of the group is discarded.
  z.object({
    type: z.literal('proposal_group_decision'),
    briefingId: z.string().min(1).max(100),
    grupo: z.string().min(1).max(100),
    aprobar: z.array(z.string().min(1).max(100)).max(50),
  }),
  z.object({
    type: z.literal('proposal_decision'),
    briefingId: z.string().min(1).max(100),
    actionId: z.string().min(1).max(100),
    accepted: z.boolean(),
  }),
  // Menu panels (Hoy, Auditoría, Dispositivos, Herramientas, Estado). See panels.js.
  z.object({
    type: z.literal('panel_get'),
    panel: z.enum(['hoy', 'audit', 'devices', 'tools', 'status', 'memoria']),
    filtros: z.record(z.string().max(40), z.string().max(80)).optional(),
  }),
  z.object({
    type: z.literal('panel_action'),
    panel: z.enum(['devices', 'tools', 'status', 'memoria']),
    accion: z.string().min(1).max(40),
    id: z.string().min(1).max(100),
    valor: z.string().max(80).optional(),
  }),
  // Salesforce only: "next step" panel of a case. Executed WITHOUT the model (direct read tool call as the session's user).
  z.object({ type: z.literal('siguiente_paso_request'), caseId: z.string().regex(SF_ID), requestId: z.string().max(64).optional() }),
  // Usage panel (read-only). refresh=true ignores the cache.
  z.object({ type: z.literal('usage_get'), refresh: z.boolean().optional() }),
  // Development agents. Merging exists only here (never as a model tool): it is tied to the reviewed SHA
  // and to the PR number the user types in the app.
  z.object({ type: z.literal('agents_list') }),
  z.object({ type: z.literal('agents_history'), limit: z.number().int().min(1).max(100).optional() }),
  z.object({ type: z.literal('agent_diff'), runId: z.string().min(1).max(64) }),
  z.object({
    type: z.literal('agent_merge'),
    runId: z.string().min(1).max(64),
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    numero: z.number().int().positive(),
  }),
  // Cancel an open agent. With cerrarPr=true it also closes its pull request without merging (then `numero` is required).
  z.object({
    type: z.literal('agent_cancel'),
    runId: z.string().min(1).max(64),
    cerrarPr: z.boolean().optional(),
    numero: z.number().int().positive().optional(),
  }),
  // Request changes on a PR: relaunches the agent on the same branch with this comment. It merges nothing.
  z.object({ type: z.literal('agent_request_changes'), runId: z.string().min(1).max(64), feedback: z.string().trim().min(1).max(1500) }),
]);
