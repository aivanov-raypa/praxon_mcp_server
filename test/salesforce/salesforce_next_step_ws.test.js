import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../../src/app.js';
import { PgAudit } from '../../src/audit/pg.js';
import { PgConversationStore } from '../../src/conversation/pg.js';
import { PgTicketStore, TicketVerifier } from '../../src/auth/ticket.js';
import { loadConfig } from '../../src/config.js';
import { migrate } from '../../src/db/schema.js';
import { FakeSalesforce } from '../../src/connectors/salesforce/fake.js';
import { SalesforceError } from '../../src/connectors/salesforce/errors.js';
import { nextStepsTools } from '../../src/connectors/salesforce/tools/next_steps.js';
import { keys, sign } from '../support/ticket-helpers.js';

const ORIGIN = 'https://raypa.lightning.force.com';
const pem = keys.publicKey.export({ type: 'spki', format: 'pem' });
const CASE = '500xx000000AbCdAAK';
const ME = '005xx0000000001';
let app;
let db;
afterEach(async () => {
  await app?.server.close();
  await db?.close();
});

const overview = { id: CASE, number: '00012345', status: 'New', statusLabel: 'Nuevo', isClosed: false, owner: { type: 'queue', id: '00G1', name: 'SATAdmin' }, stageEntry: new Date().toISOString(), sla: { breached: false }, pendingResponse: false, contact: { email: 'c@d.com' }, account: { id: 'a' }, counts: {}, stage: { keyFields: [], options: [] } };
const calls = [];
const stub = () =>
  Object.assign(new FakeSalesforce(), {
    getCaseOverview: async (actor, { caseId }) => {
      calls.push({ actor, caseId });
      if (caseId.startsWith('500404')) throw new SalesforceError('No existe o no lo ves.', 404);
      if (caseId.startsWith('500boom')) throw new Error('detalle interno secreto');
      return overview;
    },
    getCaseWork: async () => ({ workOrders: [], appointments: [], serviceReports: [] }),
    getRelatedCases: async () => ({ parent: null, children: [] }),
    getCaseNotes: async () => ({ notes: [] }),
    getCaseEmails: async () => ({ total: 0, emails: [] }),
  });

async function start(env = {}) {
  db = new PGlite();
  await migrate(db);
  const config = loadConfig({ PRAXON_TOKEN: 'token-de-pruebas-1234', PORT: '0', HOST: '127.0.0.1', ...env });
  const ticketVerifier = new TicketVerifier({ publicKey: pem, audience: 'praxon-prod', issuer: 'salesforce-raypa', orgId: '00Dxx0000000001', allowedOrigins: [ORIGIN], store: new PgTicketStore(db), sessionSeconds: 3600 });
  const salesforce = stub();
  app = createApp(config, { audit: new PgAudit(db), db, conversations: new PgConversationStore(db), ticketVerifier, salesforce });
  // The connector index registers it in production; here it is added if it is not there yet (same registry the server reads).
  if (!app.registry.get('salesforce_get_next_steps')) for (const t of nextStepsTools(salesforce)) app.registry.register(t);
  return { port: await app.server.listen() };
}
const open = (port, ticket) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ['praxon.v1', ticket], { headers: { Origin: ORIGIN } });
    ws.messages = [];
    ws.on('message', (m) => ws.messages.push(JSON.parse(m)));
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
const waitFor = async (ws, pred) => {
  for (let i = 0; i < 300; i++) {
    const m = ws.messages.find(pred);
    if (m) return m;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no llegó: ${JSON.stringify(ws.messages)}`);
};
const ask = (ws, caseId = CASE, requestId = 'r1') => ws.send(JSON.stringify({ type: 'siguiente_paso_request', caseId, requestId }));

describe('siguiente_paso over WebSocket', () => {
  it('answers a siguiente_paso_request without the model, as the session user, and audits it', async () => {
    const { port } = await start();
    const ws = await open(port, sign({ roles: ['Praxon_Read'] }));
    ask(ws);
    const m = await waitFor(ws, (x) => x.type === 'siguiente_paso');
    expect(m).toMatchObject({ requestId: 'r1', caseId: CASE, state: { status: 'New', ownerMe: false } });
    expect(m.actions[0]).toMatchObject({ rank: 1, kind: 'take', tool: 'salesforce_take_case', args: { caseId: CASE }, blocked: null, risk: 'write' });
    expect(m.notice).toMatch(/datos/);
    expect(calls.at(-1).actor).toEqual({ org: '00Dxx0000000001', user: ME });
    expect(ws.messages.some((x) => x.type === 'assistant_chunk' || x.type === 'confirm_request')).toBe(false);
    const events = await app.audit.tail({ event: 'tool_call', limit: 20 });
    expect(events.find((e) => e.tool === 'salesforce_get_next_steps')).toMatchObject({ ok: true, via: 'siguiente_paso', user: ME, org: '00Dxx0000000001', args: { caseId: CASE } });
    ws.close();
  });

  it('rejects an invalid caseId at the schema', async () => {
    const { port } = await start();
    const ws = await open(port, sign({ roles: ['Praxon_Read'] }));
    ask(ws, 'no-es-un-id');
    expect(await waitFor(ws, (x) => x.type === 'error')).toMatchObject({ message: 'Mensaje no válido.' });
    ws.close();
  });

  it('maps errors: not found keeps its controlled message, anything else is generic', async () => {
    const { port } = await start();
    const ws = await open(port, sign({ roles: ['Praxon_Read'] }));
    ask(ws, '500404000000AbCdAA', 'a');
    expect(await waitFor(ws, (x) => x.requestId === 'a' && x.type === 'siguiente_paso_error')).toMatchObject({ code: 'not_found', message: 'No existe o no lo ves.' });
    ask(ws, '500boom00000AbCdAA', 'b');
    const e = await waitFor(ws, (x) => x.requestId === 'b' && x.type === 'siguiente_paso_error');
    expect(e.code).toBe('error');
    expect(JSON.stringify(e)).not.toContain('secreto');
    ws.close();
  });

  it('is unavailable when the tool is disabled', async () => {
    const { port } = await start();
    const ws = await open(port, sign({ roles: ['Praxon_Read'] }));
    app.registry.isDisabled = (name) => name === 'salesforce_get_next_steps';
    ask(ws);
    expect(await waitFor(ws, (x) => x.type === 'siguiente_paso_error')).toMatchObject({ code: 'unavailable' });
    ws.close();
  });

  it('is limited per user and minute', async () => {
    const { port } = await start({ SF_NEXT_STEP_PER_MINUTE: '2' });
    const ws = await open(port, sign({ roles: ['Praxon_Read'] }));
    for (const id of ['1', '2', '3']) ask(ws, CASE, id);
    const e = await waitFor(ws, (x) => x.type === 'siguiente_paso_error');
    expect(e).toMatchObject({ requestId: '3', code: 'rate_limited' });
    expect(ws.messages.filter((x) => x.type === 'siguiente_paso')).toHaveLength(2);
    ws.close();
  });

  it('is not available for the other entries (technical-team connections get the plain error)', async () => {
    const { port } = await start({ ALLOW_LEGACY_TOKEN: 'true' });
    const ws = await new Promise((resolve, reject) => {
      const w = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Authorization: 'Bearer token-de-pruebas-1234' } });
      w.messages = [];
      w.on('message', (m) => w.messages.push(JSON.parse(m)));
      w.on('open', () => resolve(w));
      w.on('error', reject);
    });
    ask(ws);
    expect(await waitFor(ws, (x) => x.type === 'error')).toMatchObject({ message: expect.stringMatching(/Salesforce/) });
    ws.close();
  });
});
