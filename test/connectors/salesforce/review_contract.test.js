import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { HttpSalesforce } from '../../../src/connectors/salesforce/http_client.js';
import { SalesforceError } from '../../../src/connectors/salesforce/errors.js';
import { createSalesforceConnector } from '../../../src/connectors/salesforce/index.js';
import { mapSfError } from '../../../src/connectors/salesforce/tools/shared.js';
import { auditError } from '../../../src/audit/args.js';
import { editSchema, parseBlocks } from '../../../src/engine/blocks.js';
import { Orchestrator } from '../../../src/engine/orchestrator.js';
import { Session } from '../../../src/engine/session.js';
import { MemoryAudit } from '../../../src/audit/log.js';
import { ToolRegistry, defineTool } from '../../../src/tools/registry.js';
import { stubModel, use, config } from '../../support/helpers.js';

const A = { org: '00Dxx0000000001', user: '005xx0000000001' };
const CASE = '500xx0000000001AAA';
const BASE = 'https://raypa.my.salesforce.com/services/apexrest/praxon/v1';

function client(replies) {
  const calls = [];
  const oauth = { accessToken: async () => ({ token: 'AT', instanceUrl: 'https://raypa.my.salesforce.com' }), invalidate: () => {} };
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    const status = r.status ?? 200;
    return { ok: status < 400, status, json: async () => r.body, text: async () => JSON.stringify(r.body ?? ''), body: { cancel: async () => {} } };
  };
  return { c: new HttpSalesforce({ oauth, fetchImpl }), calls };
}
const ok = (data = {}) => ({ body: { ok: true, data } });

describe('JS client sends what PraxonApi accepts', () => {
  it('appointment dates go out as full ISO UTC date-times (the Apex pattern needs the time part)', async () => {
    const { c, calls } = client([ok({ id: 'x' })]);
    await c.createServiceAppointment(A, { caseId: CASE, subject: 'S', earliestStart: '2026-12-10', dueDate: '2026-12-12T09:00:00+01:00', durationMinutes: 60 });
    expect(calls[0].body).toEqual({ subject: 'S', earliestStart: '2026-12-10T00:00:00.000Z', dueDate: '2026-12-12T08:00:00.000Z', durationMinutes: 60 });
    expect(calls[0].body.earliestStart).toMatch(/^\d{4}-\d{2}-\d{2}T[0-9:.]+(Z|[+-]\d{2}:?\d{2})$/);
  });
  it('appointment duration is capped at 1440 minutes like the Apex', async () => {
    const { c, calls } = client([ok()]);
    await expect(c.createServiceAppointment(A, { caseId: CASE, subject: 'S', earliestStart: '2026-12-10', dueDate: '2026-12-12', durationMinutes: 1441 })).rejects.toMatchObject({ code: 'invalid' });
    expect(calls).toHaveLength(0);
  });
  it('email subject with a line break, related reason over 80 characters and a 1-character product search are refused before the call', async () => {
    const { c, calls } = client([ok()]);
    await expect(c.sendCaseEmail(A, { caseId: CASE, to: ['a@x.es'], subject: 'a\nBcc: b@x.es', body: 'B' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(c.createRelatedCase(A, { caseId: CASE, mode: 'derived', subject: 'S', reason: 'x'.repeat(81) })).rejects.toMatchObject({ code: 'invalid' });
    await expect(c.searchQuoteProducts(A, { quoteId: '0Q0xx0000000001AAA', q: 'a' })).rejects.toMatchObject({ code: 'invalid' });
    expect(calls).toHaveLength(0);
  });
  it('email body carries cc only when there is one, with lower-risk validated addresses', async () => {
    const { c, calls } = client([ok({ emailMessageId: 'x' })]);
    await c.sendCaseEmail(A, { caseId: CASE, to: ['a@x.es'], cc: ['b@x.es'], subject: 'S', body: 'B' });
    expect(calls[0].body).toEqual({ to: ['a@x.es'], cc: ['b@x.es'], subject: 'S', body: 'B' });
    await expect(c.sendCaseEmail(A, { caseId: CASE, to: ['a@x.es'], cc: ['no-es-correo'], subject: 'S', body: 'B' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(c.sendCaseEmail(A, { caseId: CASE, to: ['a@x.es', 'b@x.es', 'c@x.es'], cc: ['d@x.es', 'e@x.es', 'f@x.es'], subject: 'S', body: 'B' })).rejects.toMatchObject({ code: 'invalid' });
  });
  it('a POST is sent once: neither a 500 nor a network error is repeated', async () => {
    for (const reply of [{ status: 500, body: { ok: false, code: 'server_error' } }, new TypeError('fetch failed')]) {
      const { c, calls } = client([reply, ok({ owner: {} })]);
      await expect(c.takeCase(A, { caseId: CASE })).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/no ha confirmado/) });
      expect(calls).toHaveLength(1);
    }
  });
  it('stage assistant: a managed case is never reported as unmanaged, and the SLA is read when the Apex sends it', async () => {
    const { c, calls } = client([ok({ status: 'New', statusLabel: 'Nuevo', keyFields: [], classification: false, options: [{ status: 'Evaluando', label: 'Evaluando', missing: [], ready: true }] })]);
    const r = await c.getStageAssistant(A, { caseId: CASE });
    expect(calls[0].url).toBe(`${BASE}/case/${CASE}/stage`);
    expect(r.managed).toBe(true);
    expect(r.suggestions[0]).toMatch(/Puedes avanzar/);
    const { c: c2 } = client([ok({ managed: false, options: [] })]);
    expect((await c2.getStageAssistant(A, { caseId: CASE })).suggestions[0]).toMatch(/no usa el proceso/);
    const { c: c3 } = client([ok({ managed: true, options: [], sla: { dueAt: '2026-12-07T10:00:00Z', hours: 24, breached: true } })]);
    expect((await c3.getStageAssistant(A, { caseId: CASE })).sla).toEqual({ dueAt: '2026-12-07', hours: 24, breached: true });
  });
});

describe('send_case_email shows and edits cc', () => {
  const registry = new ToolRegistry().registerConnector(createSalesforceConnector({ client: {} }));
  const tool = registry.get('salesforce_send_case_email');
  const args = tool.input.parse({ caseId: CASE, to: ['ana@cliente.com'], cc: ['jefe@cliente.com'], subject: 'Su caso', body: 'Hola' });
  it('the borrador block lists the cc recipients', () => {
    expect(parseBlocks([tool.preview(args)]).blocks[0]).toMatchObject({ tipo: 'borrador', para: ['ana@cliente.com'], cc: ['jefe@cliente.com'] });
    const noCc = tool.input.parse({ caseId: CASE, to: ['ana@cliente.com'], subject: 'S', body: 'B' });
    expect(tool.preview(noCc)).not.toHaveProperty('cc');
  });
  it('cc can be edited, is validated and cannot repeat a "to" address or exceed 5 recipients', () => {
    expect(tool.input.parse(tool.applyEdit(args, editSchema.parse({ cc: [] }))).cc).toEqual([]);
    expect(tool.input.parse(tool.applyEdit(args, editSchema.parse({ cc: ['otro@cliente.com'] }))).cc).toEqual(['otro@cliente.com']);
    expect(() => tool.input.parse(tool.applyEdit(args, { cc: ['ana@cliente.com'] }))).toThrow();
    expect(() => tool.input.parse(tool.applyEdit(args, { cc: ['malo'] }))).toThrow();
    expect(() => tool.input.parse(tool.applyEdit(args, { cc: ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com', 'e@x.com'] }))).toThrow();
  });
  it('the confirmation summary names cc and long field values are not cut at 80 characters', () => {
    expect(tool.summarize(args)).toMatch(/\(cc: jefe@cliente.com\)/);
    const upd = registry.get('salesforce_update_case_fields');
    const long = `${'a'.repeat(150)}FIN`;
    const a = upd.input.parse({ caseId: CASE, expectedStatus: 'Nuevo', fields: { Preliminary_Diagnosis__c: long } });
    expect(upd.summarize(a)).toContain('FIN');
  });
});

describe('error handling keeps the code and does not log Salesforce text', () => {
  it('mapSfError keeps code and missing; auditError logs only the code for business refusals', () => {
    const err = mapSfError(Object.assign(new SalesforceError('x@cliente.com no está entre ellas', 422), { code: 'not_allowed' }));
    expect(err.code).toBe('not_allowed');
    const req = mapSfError(new SalesforceError('m', 422, { code: 'requirements', missing: ['A'] }));
    expect(req).toMatchObject({ code: 'requirements', missing: ['A'] });
    const logged = auditError({ connector: 'salesforce' }, err);
    expect(logged).toMatch(/not_allowed/);
    expect(logged).not.toContain('cliente.com');
    expect(auditError({ connector: 'salesforce' }, new SalesforceError('No existe ese caso (o no tienes acceso a él).', 404))).toMatch(/No existe/);
  });
});

describe('Salesforce writes never run without confirmation, even if DIRECT_WRITE_TOOLS names them', () => {
  it('asks for confirmation and executes nothing', async () => {
    const done = vi.fn(async () => ({ ok: true }));
    const registry = new ToolRegistry();
    registry.register(
      defineTool({ connector: 'salesforce', name: 'salesforce_prueba', risk: 'write', description: 'Escritura de prueba.', input: z.object({ ordenExplicita: z.boolean().optional() }), summarize: () => 'Hacer algo', execute: done }),
    );
    const orchestrator = new Orchestrator({
      model: stubModel([use('salesforce_salesforce_prueba', { ordenExplicita: true })]),
      registry,
      audit: new MemoryAudit(),
      config: { ...config, DIRECT_WRITE: true, DIRECT_WRITE_TOOLS: ['salesforce_salesforce_prueba'] },
      systemPrompt: 'test',
    });
    const session = new Session('sesion-de-prueba-2', 'alex');
    session.groups = ['base', 'sf-read', 'sf-write'];
    const out = [];
    await orchestrator.handleUserText(session, { text: 'hazlo' }, (m) => out.push(m));
    expect(out.some((m) => m.type === 'confirm_request')).toBe(true);
    expect(done).not.toHaveBeenCalled();
  });
});
