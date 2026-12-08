import { ownerKey } from './identity.js';
import { randomUUID } from 'node:crypto';
import { SentenceChunker } from './chunker.js';
import { CONFIRMATION_ERRORS, checkConfirmation, createPending } from './confirmations.js';
import { appendUserText, trimHistory } from './session.js';
import { MAX_BATCH, resumenDeLote } from './batch.js';
import { serializeResult, resultText } from '../tools/result.js';
import { canUse } from '../tools/groups.js';
import { auditArgs, auditError, toolErrorMessage } from '../audit/args.js';
import { parseBlocks } from './blocks.js';

const MAX_RESULT_CHARS = 8000;

/** A turn = one user request (or a confirmation) until the assistant finishes responding. */
function newTurn(requestId, audio = false, byUser = false) {
  const controller = new AbortController();
  return {
    id: randomUUID(),
    requestId,
    /** The app supports server audio in this turn. */
    audio,
    /** The turn originates from a user message (not from a confirmation): only then can there be an explicit order. */
    byUser,
    /** Blocks tools asked to show: they go out together once the answer is written (sources and tables sit under the text). */
    blocks: [],
    /** Ordered queue of messages to the app: the audio of each sentence is synthesized in parallel but sent in order. */
    out: Promise.resolve(),
    signal: controller.signal,
    get aborted() {
      return controller.signal.aborted;
    },
    abort: () => controller.abort(),
  };
}

const serialize = (out) => serializeResult(out, MAX_RESULT_CHARS);

const toolError = (id, message) => ({ type: 'tool_result', tool_use_id: id, is_error: true, content: `Error: ${message}` });

/**
 * Model <-> tools loop. The model only calls registry tools; write ones
 * stay pending until the user confirms. Every action leaves a trace in the audit log.
 *
 * emit(msg) sends a message to the app: assistant_chunk | assistant_done | confirm_request | error.
 */
export class Orchestrator {
  #model;
  #registry;
  #audit;
  #config;
  #system;
  #now;
  #voice;
  #pause;

  constructor({ model, registry, audit, config, systemPrompt, voice = null, pause = null, now = Date.now }) {
    this.#pause = pause;
    this.#voice = voice;
    this.#model = model;
    this.#registry = registry;
    this.#audit = audit;
    this.#config = config;
    this.#system = systemPrompt;
    this.#now = now;
  }

  // ---------- Public API ----------

  handleUserText(session, { text, requestId, audio }, emit) {
    const turn = this.#startTurn(session, requestId, audio === 'mp3', true); // immediately interrupts the previous turn
    return session.runExclusive(async () => {
      if (session.pending) {
        // "It only runs if the next message is an explicit confirmation": any other message cancels it.
        await this.#log({ event: 'confirm_result', sessionId: session.id, actionId: session.pending.actionId, outcome: 'discarded_new_message' });
        session.pending = null;
      }
      await this.#log({ event: 'user_text', sessionId: session.id, user: session.user, text, requestId });
      appendUserText(session.history, text);
      trimHistory(session.history, this.#config.MAX_HISTORY_MESSAGES);
      if (turn.aborted) return; // it has been superseded by a more recent message
      await this.#loop(session, turn, emit);
      await turn.out; // the turn does not end until everything has been sent (including audio)
    });
  }

  handleConfirm(session, { actionId, accepted, edicion }, emit) {
    return session.runExclusive(async () => {
      const check = checkConfirmation(session.pending, actionId, this.#now());
      if (!check.ok) {
        await this.#log({ event: 'confirm_result', sessionId: session.id, actionId, outcome: check.reason });
        if (check.reason === 'expired') session.pending = null;
        emit({ type: 'error', message: CONFIRMATION_ERRORS[check.reason] });
        return;
      }
      // Edits to the proposal (the draft's text, lines taken out) are applied BEFORE consuming the confirmation: if they are not
      // valid, the proposal stays pending as it was. What runs is exactly what the user saw and approved.
      let edited = null;
      if (accepted && edicion) {
        const [a] = session.pending.actions;
        const tool = this.#registry.get(a.toolName);
        if (session.pending.actions.length !== 1 || typeof tool?.applyEdit !== 'function') {
          emit({ type: 'error', code: 'edicion_rechazada', message: 'Esta acción no admite cambios antes de confirmar.' });
          return;
        }
        try {
          const args = tool.input.parse(tool.applyEdit(a.args, edicion));
          edited = { args, summary: await tool.summarize(args, { session, user: session.user }) };
          // summarize yields: a cancel or an expiry may have happened meanwhile (cancel does not take the session lock)
          const again = checkConfirmation(session.pending, actionId, this.#now());
          if (!again.ok) throw new Error(CONFIRMATION_ERRORS[again.reason]);
        } catch (err) {
          emit({ type: 'error', code: 'edicion_rechazada', message: `Los cambios no son válidos: ${String(err.message).slice(0, 160)}` });
          return;
        }
      }
      const pending = session.pending;
      session.pending = null;
      if (edited) Object.assign(pending.actions[0], edited);
      const turn = this.#startTurn(session, pending.turn.requestId, pending.turn.audio);
      const show = (blocks) => turn.blocks.push(...blocks);
      const { assistantContent, toolUses, results } = pending.turn;
      await this.#log({
        event: 'confirm_result',
        sessionId: session.id,
        user: session.user,
        actionId,
        tool: pending.actions.map((a) => a.toolName).join(','),
        outcome: accepted ? 'accepted' : 'declined',
        ...(edited && { edited: true, editedArgs: auditArgs(this.#registry.get(pending.actions[0].toolName), edited.args) }),
      });

      // All actions in the batch are accepted or rejected at once; each one is executed (and audited) separately.
      for (const a of pending.actions) {
        const tu = toolUses[a.index];
        results[a.index] = accepted
          ? await this.#exec(this.#registry.get(a.toolName), a.args, tu, session, show)
          : {
              type: 'tool_result',
              tool_use_id: tu.id,
              content: JSON.stringify({ cancelada: true, mensaje: 'El usuario ha cancelado la acción. No se ha ejecutado nada.' }),
            };
      }
      if (accepted) this.#resultCard(pending.actions, results, emit);
      const outcome = this.#finishTools(session, turn, assistantContent, toolUses, results);
      if (outcome === 'done') await this.#loop(session, turn, emit);
      await turn.out;
    });
  }

  /** Card with what was just done (visible plan): what was executed and what failed. Not read aloud. */
  #resultCard(actions, results, emit) {
    const MAX = 12;
    const clip = (s) => String(s).replace(/^Voy a /, '').replace(/^./, (c) => c.toUpperCase()).slice(0, 90);
    const filas = actions.slice(0, MAX).map((a) => {
      const fallo = results[a.index]?.is_error;
      return { etiqueta: clip(a.summary), valor: fallo ? 'No se ha hecho' : '', estado: fallo ? 'critico' : 'ok' };
    });
    if (actions.length > MAX) filas.push({ etiqueta: `y ${actions.length - MAX} más`, valor: '' });
    if (actions.some((a, i) => a.toolName === 'myraypa_actualizar_ticket' && !results[a.index]?.is_error)) {
      filas.push({ etiqueta: 'Deshacer', valor: 'di «deshaz eso»' });
    }
    emit({ type: 'card', titulo: actions.length === 1 ? 'Hecho' : `Hecho · ${actions.length} cambios`, filas });
  }

  /** The user asks to stop: cuts the response in progress and discards the pending action. */
  async cancel(session, emit) {
    this.abortTurn(session);
    await this.dropPending(session, 'cancelled_by_user');
    emit({ type: 'assistant_done' });
  }

  abortTurn(session) {
    session.currentTurn?.abort();
  }

  async dropPending(session, outcome) {
    if (!session.pending) return;
    const { actionId } = session.pending;
    session.pending = null;
    await this.#log({ event: 'confirm_result', sessionId: session.id, actionId, outcome });
  }

  // ---------- Internals ----------

  #startTurn(session, requestId, audio = false, byUser = false) {
    session.currentTurn?.abort();
    const turn = newTurn(requestId, audio, byUser);
    session.currentTurn = turn;
    return turn;
  }

  /** Queues a message for the app, preserving order. It is not sent if the turn has been interrupted. */
  #say(turn, emit, msg) {
    turn.out = turn.out.then(() => this.#deliver(turn, emit, msg));
  }

  /** One sentence of the response: with ElevenLabs audio if the app supports it; if that fails, text only (Android voice). */
  #sayChunk(turn, emit, text, previousText, raw) {
    // `markdown`: the sentence as the model wrote it, only when it carries formatting (line breaks, lists, bold); `text` stays clean for voice.
    const shown = raw && /[\n*`]|^\s*\d+[.)]\s/.test(raw) ? { markdown: raw.slice(0, 4000) } : {};
    if (!turn.audio || !this.#voice) {
      this.#say(turn, emit, { type: 'assistant_chunk', text, ...shown });
      return;
    }
    const audio = this.#voice.synthesize(text, { signal: turn.signal, previousText }).catch(() => null); // starts right away, in parallel
    turn.out = turn.out.then(async () => {
      const a = await audio;
      this.#deliver(turn, emit, a ? { type: 'assistant_audio', text, ...shown, format: a.format, data: a.data } : { type: 'assistant_chunk', text, ...shown });
    });
  }

  #deliver(turn, emit, msg) {
    if (turn.aborted) return;
    try {
      emit(turn.requestId ? { ...msg, requestId: turn.requestId } : msg);
    } catch (err) {
      console.error('[envio]', err.message);
    }
  }

  async #loop(session, turn, emit) {
    for (let step = 0; step < this.#config.MAX_TOOL_ITERATIONS; step++) {
      let previous = '';
      const chunker = new SentenceChunker((text, raw) => {
        this.#sayChunk(turn, emit, text, previous, raw);
        previous = text;
      });
      let message;
      try {
        for await (const ev of this.#model.stream({
          system: typeof this.#system === 'function' ? this.#system(session) : this.#system,
          messages: session.history,
          tools: this.#registry.forModel((t) => canUse(session.groups, t)),
          model: this.#config.MODEL_DEFAULT,
          owner: ownerKey(session),
          signal: turn.signal,
        })) {
          if (turn.aborted) return;
          if (ev.type === 'text') chunker.push(ev.text);
          else if (ev.type === 'message') message = ev;
        }
        if (!message) throw new Error('el modelo no devolvió ningún mensaje');
      } catch (err) {
        if (turn.aborted) return;
        console.error('[modelo]', String(err.message).slice(0, 500));
        await this.#log({ event: 'model_error', sessionId: session.id, message: err.message });
        this.#flushBlocks(turn, emit);
        this.#say(turn, emit, { type: 'error', message: err.name === 'BudgetError' ? err.message : 'No he podido consultar el modelo. Inténtalo de nuevo.' });
        return;
      }
      if (turn.aborted) return;
      chunker.flush();

      const toolUses = message.content.filter((b) => b.type === 'tool_use');
      if (toolUses.length === 0) {
        if (message.content.length) session.history.push({ role: 'assistant', content: message.content });
        this.#flushBlocks(turn, emit);
        this.#say(turn, emit, { type: 'assistant_done' });
        return;
      }
      const outcome = await this.#runTools(session, turn, message.content, toolUses, emit);
      if (outcome !== 'done') return;
    }
    await this.#log({ event: 'model_error', sessionId: session.id, message: 'demasiadas iteraciones de herramientas' });
    this.#flushBlocks(turn, emit);
    this.#say(turn, emit, { type: 'error', message: 'Me he liado con demasiados pasos. ¿Me lo puedes pedir de otra forma?' });
  }

  /**
   * Runs the reads from the model's message and gathers the writes into a SINGLE pending batch awaiting confirmation:
   * "pon todos con fecha de hoy y prioridad alta" is a single question, not one per ticket and per change.
   * @returns {'done'|'paused'|'aborted'}
   */
  async #runTools(session, turn, assistantContent, toolUses, emit) {
    const results = new Array(toolUses.length);
    const batch = [];
    const show = (blocks) => turn.blocks.push(...blocks);
    for (let k = 0; k < toolUses.length; k++) {
      const tu = toolUses[k];
      const tool = this.#registry.get(tu.name);
      if (!tool) {
        await this.#log({ event: 'tool_call', sessionId: session.id, tool: tu.name, ok: false, error: 'herramienta desconocida' });
        results[k] = toolError(tu.id, `La herramienta ${tu.name} no existe.`);
        continue;
      }
      if (this.#registry.isDisabled(tool.name)) {
        await this.#log({ event: 'tool_call', sessionId: session.id, tool: tool.name, ok: false, error: 'herramienta desactivada' });
        results[k] = toolError(tu.id, `La herramienta ${tool.name} está desactivada por el usuario.`);
        continue;
      }
      if (!canUse(session.groups, tool)) {
        await this.#log({ event: 'tool_call', sessionId: session.id, tool: tool.name, ok: false, error: 'sin permiso para esta herramienta' });
        results[k] = toolError(tu.id, `Tu usuario no tiene acceso a la herramienta ${tool.name}. No se ha hecho nada.`);
        continue;
      }
      const parsed = tool.input.safeParse(tu.input ?? {});
      if (!parsed.success) {
        const detail = parsed.error.issues.map((i) => `${i.path.join('.') || 'entrada'}: ${i.message}`).join('; ');
        await this.#log({ event: 'tool_call', sessionId: session.id, tool: tool.name, ok: false, error: `parámetros no válidos: ${detail}` });
        results[k] = toolError(tu.id, `Parámetros no válidos (${detail}).`);
        continue;
      }
      if (tool.risk === 'write' && this.#pause?.active) {
        await this.#log({ event: 'tool_call', sessionId: session.id, tool: tool.name, ok: false, error: 'bloqueada: modo pausa' });
        results[k] = toolError(tu.id, this.#pause.message());
        continue;
      }

      if (tool.risk === 'write' && this.#isDirect(tool, parsed.data, toolUses, turn, session)) {
        results[k] = await this.#execDirect(tool, parsed.data, tu, session, emit, show);
        continue;
      }

      if (tool.risk === 'write') {
        if (batch.length >= MAX_BATCH) {
          results[k] = toolError(tu.id, `Demasiados cambios a la vez (máximo ${MAX_BATCH} por confirmación). Este no se ha hecho: propónlo en el siguiente paso.`);
          continue;
        }
        try {
          batch.push({ index: k, toolName: tool.name, args: parsed.data, summary: await tool.summarize(parsed.data, { session, user: session.user }) });
        } catch (err) {
          await this.#log({ event: 'tool_call', sessionId: session.id, tool: tool.name, ok: false, error: err.message });
          results[k] = toolError(tu.id, err.message);
        }
        continue;
      }

      results[k] = await this.#exec(tool, parsed.data, tu, session, show);
    }
    if (turn.aborted) return 'aborted';

    if (batch.length) {
      const { summary, items } = resumenDeLote(batch.map((a) => a.summary), new Date(this.#now()));
      const pending = createPending({
        actions: batch,
        summary,
        items,
        ttlMs: this.#config.CONFIRM_TTL_MS,
        now: this.#now(),
        turn: { assistantContent, toolUses, results, requestId: turn.requestId, audio: turn.audio },
      });
      // A single proposal can show what exactly will be done (draft, lines, diff) and, if the tool allows it, be corrected first.
      const only = batch.length === 1 ? this.#registry.get(batch[0].toolName) : null;
      let block = null;
      if (typeof only?.preview === 'function') {
        try {
          block = parseBlocks([await only.preview(batch[0].args, { session, user: session.user })]).blocks[0] ?? null;
        } catch (err) {
          await this.#log({ event: 'tool_call', sessionId: session.id, tool: only.name, ok: false, error: `vista previa: ${err.message}` });
        }
      }
      session.pending = pending;
      await this.#log({
        event: 'confirm_requested',
        sessionId: session.id,
        user: session.user,
        actionId: pending.actionId,
        tool: batch.map((a) => a.toolName).join(','),
        args: batch.length === 1 ? batch[0].args : undefined,
        actions: batch.length > 1 ? batch.map((a) => ({ tool: a.toolName, args: a.args, summary: a.summary })) : undefined,
        summary,
      });
      // The question is read with the same voice as the rest; if there is no audio, the app reads it with the Android one.
      const spoken = turn.audio && this.#voice ? await this.#voice.synthesize(`${summary}. ¿Confirmas?`, { signal: turn.signal }).catch(() => null) : null;
      this.#flushBlocks(turn, emit);
      this.#say(turn, emit, {
        type: 'confirm_request',
        actionId: pending.actionId,
        summary,
        ...(items && { items }),
        ...(block && { block, editable: typeof only.applyEdit === 'function' }),
        ...(spoken && { audio: { format: spoken.format, data: spoken.data } }),
      });
      return 'paused';
    }
    return this.#finishTools(session, turn, assistantContent, toolUses, results);
  }

  /** All the message's tools have results: the history is updated at once, in the order of the calls. */
  #finishTools(session, turn, assistantContent, toolUses, results) {
    session.history.push({ role: 'assistant', content: assistantContent }, { role: 'user', content: toolUses.map((_, i) => results[i]) });
    return turn.aborted ? 'aborted' : 'done';
  }

  /**
   * Does it run without asking for confirmation? Only if the user ordered it explicitly: tool from the allowed
   * list (changes that can be undone or added), ordenExplicita flag, a SINGLE change in the message (one ticket),
   * turn originating from a message of theirs and nothing pending. Everything else (batches, deletions, hours...) still asks for confirmation.
   */
  #isDirect(tool, args, toolUses, turn, session) {
    if (!this.#config.DIRECT_WRITE || !turn.byUser || session.pending) return false;
    if (tool.connector === 'salesforce') return false; // Salesforce writes always go through the human's confirmation, whatever the configuration says
    if (!(this.#config.DIRECT_WRITE_TOOLS ?? []).includes(tool.name) || args.ordenExplicita !== true) return false;
    return toolUses.filter((u) => this.#registry.get(u.name)?.risk === 'write').length === 1;
  }

  async #execDirect(tool, args, tu, session, emit, show) {
    let summary;
    try {
      summary = await tool.summarize(args, { session, user: session.user });
    } catch (err) {
      await this.#log({ event: 'tool_call', sessionId: session.id, tool: tool.name, ok: false, error: err.message });
      return toolError(tu.id, err.message);
    }
    await this.#log({ event: 'direct_write', sessionId: session.id, user: session.user, tool: tool.name, args: auditArgs(tool, args), summary });
    const res = await this.#exec(tool, args, tu, session, show);
    this.#resultCard([{ index: 0, toolName: tool.name, summary }], [res], emit);
    return res;
  }

  async #exec(tool, args, tu, session, show = null) {
    // Last barrier: a confirmation pending from before the pause does not run either.
    if (tool.risk === 'write' && this.#pause?.active) {
      await this.#log({ event: 'tool_call', sessionId: session.id, tool: tool.name, ok: false, error: 'bloqueada: modo pausa' });
      return toolError(tu.id, this.#pause.message());
    }
    if (this.#registry.isDisabled(tool.name)) return toolError(tu.id, `La herramienta ${tool.name} está desactivada por el usuario. No se ha hecho nada.`);
    // Also at confirmation: if the group was removed after the action was proposed, it does not run.
    if (!canUse(session.groups, tool)) return toolError(tu.id, `Tu usuario no tiene acceso a la herramienta ${tool.name}. No se ha hecho nada.`);
    const base = { sessionId: session.id, user: session.user, tool: tool.name, risk: tool.risk, args: auditArgs(tool, args) };
    if (tool.risk === 'write') {
      try {
        await this.#audit.record({ event: 'tool_call_start', ...base });
      } catch {
        return toolError(tu.id, 'No se ha podido registrar la auditoría, así que la acción no se ha ejecutado.');
      }
    }
    const started = this.#now();
    try {
      const content = serialize(this.#blocksOf(await tool.execute(args, { session, user: session.user }), show));
      await this.#log({ event: 'tool_call', ...base, ok: true, durationMs: this.#now() - started, result: tool.connector === 'salesforce' ? `[omitido: texto de Salesforce] ${resultText(content).length} caracteres` : resultText(content).slice(0, 500) });
      return { type: 'tool_result', tool_use_id: tu.id, content };
    } catch (err) {
      await this.#log({ event: 'tool_call', ...base, ok: false, durationMs: this.#now() - started, error: auditError(tool, err) });
      return toolError(tu.id, toolErrorMessage(tool, err));
    }
  }

  #flushBlocks(turn, emit) {
    if (!turn.blocks.length) return;
    this.#say(turn, emit, { type: 'blocks', blocks: turn.blocks.splice(0) });
  }

  /**
   * A tool can return `_bloques` (see blocks.js): they go to the app, validated, and the model only learns how many were shown
   * (it must not repeat them in its answer, and it never gets the chance to alter what the user sees).
   */
  #blocksOf(out, show) {
    if (!out || typeof out !== 'object' || Array.isArray(out) || !('_bloques' in out)) return out;
    const { _bloques, ...rest } = out;
    const { blocks, rejected } = parseBlocks(_bloques);
    if (blocks.length && show) show(blocks);
    // The anchored record links are kept in the stored result (the model's history is what a saved conversation reopens from); the model must not repeat them.
    const links = blocks.filter((b) => b.tipo === 'registro' && b.enlace && b.ancla).map((b) => ({ texto: b.ancla, titulo: b.titulo, url: b.enlace }));
    return { ...rest, bloques_mostrados: show ? blocks.length : 0, ...(links.length && { enlaces_guardados: links }), ...(rejected && { bloques_rechazados: rejected }) };
  }

  async #log(event) {
    try {
      await this.#audit.record(event);
    } catch (err) {
      console.error('[auditoria] no se pudo registrar el evento', event.event, err.message);
    }
  }
}
