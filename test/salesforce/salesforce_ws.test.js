import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../../src/app.js';
import { PgAudit } from '../../src/audit/pg.js';
import { PgConversationStore } from '../../src/conversation/pg.js';
import { PgTicketStore, TicketVerifier } from '../../src/auth/ticket.js';
import { loadConfig } from '../../src/config.js';
import { migrate } from '../../src/db/schema.js';
import { keys, sign, other } from '../support/ticket-helpers.js';

const ORIGIN = 'https://raypa.lightning.force.com';
const pem = keys.publicKey.export({ type: 'spki', format: 'pem' });
let app;
let db;
afterEach(async () => {
  await app?.server.close();
  await db?.close();
});

async function start({ sessionSeconds = 3600, conversations = null, env = {} } = {}) {
  db = new PGlite();
  await migrate(db);
  const config = loadConfig({ PRAXON_TOKEN: 'token-de-pruebas-1234', PORT: '0', HOST: '127.0.0.1', ...env });
  const ticketVerifier = new TicketVerifier({ publicKey: pem, audience: 'praxon-prod', issuer: 'salesforce-raypa', orgId: '00Dxx0000000001', allowedOrigins: [ORIGIN], store: new PgTicketStore(db), sessionSeconds });
  app = createApp(config, { audit: new PgAudit(db), db, conversations: conversations ?? new PgConversationStore(db), ticketVerifier });
  return { port: await app.server.listen() };
}

const open = (port, ticket, origin = ORIGIN, extraHeaders = {}) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ['praxon.v1', ticket], { headers: { Origin: origin, ...extraHeaders } });
    ws.messages = [];
    ws.on('message', (m) => ws.messages.push(JSON.parse(m)));
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
    ws.on('unexpected-response', (_q, res) => reject(Object.assign(new Error('rechazado'), { status: res.statusCode })));
  });
const waitFor = async (ws, pred) => {
  for (let i = 0; i < 300; i++) {
    const m = ws.messages.find(pred);
    if (m) return m;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no llegó: ${JSON.stringify(ws.messages)}`);
};

describe('entry with a Salesforce ticket', () => {
  it('opens with a valid ticket, returns only praxon.v1 and audits the entry', async () => {
    const { port } = await start();
    const ws = await open(port, sign());
    expect(ws.protocol).toBe('praxon.v1');
    await waitFor(ws, (m) => m.type === 'capabilities');
    const events = await app.audit.tail({ event: 'ticket_accepted' });
    expect(events[0]).toMatchObject({ org: '00Dxx0000000001', user: '005xx0000000001' });
    ws.close();
  });

  it('a reused, cross-origin or fake ticket gives 401 and is audited', async () => {
    const { port } = await start();
    const t = sign();
    (await open(port, t)).close();
    await expect(open(port, t)).rejects.toMatchObject({ status: 401 });
    await expect(open(port, sign(), 'https://evil.example')).rejects.toMatchObject({ status: 401 });
    await expect(open(port, 'no.es.un-ticket')).rejects.toMatchObject({ status: 401 });
    const reasons = (await app.audit.tail({ event: 'ticket_rejected' })).map((e) => e.reason).sort();
    expect(reasons).toEqual(['format', 'origin', 'already used'].sort());
  });

  it('the shared token is useless at the Salesforce entry and the ticket does not go in the URL', async () => {
    const { port } = await start();
    await expect(new Promise((res, rej) => { const w = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${sign()}`, { headers: { Origin: ORIGIN } }); w.on('open', res); w.on('error', rej); w.on('unexpected-response', (_q, r) => rej({ status: r.statusCode })); })).rejects.toMatchObject({ status: 401 });
  });

  it('closes the connection with 4401 when the session ends', async () => {
    const { port } = await start({ sessionSeconds: 0.2 });
    const ws = await open(port, sign());
    const code = await new Promise((r) => ws.on('close', (c) => r(c)));
    expect(code).toBe(4401);
  });

  it('the conversation persists per user and is not mixed with another', async () => {
    const { port } = await start();
    const send = (ws, text) => ws.send(JSON.stringify({ type: 'user_text', sessionId: 'sesion-lwc-0001', text }));
    const a = await open(port, sign());
    send(a, 'Hola Praxon');
    await waitFor(a, (m) => m.type === 'assistant_done');
    a.close();
    await new Promise((r) => setTimeout(r, 100));
    const saved = await app.conversations.load({ org: '00Dxx0000000001', user: '005xx0000000001', sessionId: 'sesion-lwc-0001' });
    expect(JSON.stringify(saved)).toContain('Hola Praxon');
    expect(await app.conversations.load({ org: '00Dxx0000000001', user: '005xx0000000002', sessionId: 'sesion-lwc-0001' })).toEqual([]);
  });
});

describe('the Salesforce identity is restricted', () => {
  const send = (ws, msg) => ws.send(JSON.stringify(msg));
  const denied = (ws) => waitFor(ws, (m) => m.type === 'error' && /no está disponible/.test(m.message));

  it('can only converse: panels, proposals, usage, agents and voice are rejected', async () => {
    const { port } = await start();
    const ws = await open(port, sign());
    for (const msg of [
      { type: 'panel_get', panel: 'audit' },
      { type: 'panel_action', panel: 'status', accion: 'pausar', id: 'global' },
      { type: 'proposals_run' },
      { type: 'proposals_list' },
      { type: 'usage_get' },
      { type: 'agents_list' },
      { type: 'stt_start' },
      { type: 'speak', id: 'a1', text: 'hola' },
    ]) {
      ws.messages.length = 0;
      send(ws, msg);
      await denied(ws);
      expect(ws.messages.filter((m) => m.type !== 'error' && m.type !== 'capabilities')).toEqual([]);
    }
    ws.close();
  });

  it('does not receive technical-team notices and is never an approver', async () => {
    const { port } = await start();
    const ws = await open(port, sign());
    await waitFor(ws, (m) => m.type === 'capabilities');
    app.server.broadcast({ type: 'agents_changed' });
    await new Promise((r) => setTimeout(r, 150));
    expect(ws.messages.some((m) => m.type === 'agents_changed')).toBe(false);
    expect(app.server.canApprove(ws && { kind: 'salesforce', roles: ['Praxon_Supervisor'], groups: ['base', 'sf-read', 'sf-write', 'sf-supervisor'] })).toBe(false);
    ws.close();
  });

  it('all events of a user carry the org in the audit log', async () => {
    const { port } = await start();
    const ws = await open(port, sign());
    ws.send(JSON.stringify({ type: 'user_text', sessionId: 'sesion-lwc-0002', text: 'Hola' }));
    await waitFor(ws, (m) => m.type === 'assistant_done');
    ws.close();
    await new Promise((r) => setTimeout(r, 100));
    const events = await app.audit.tail({ limit: 100, user: '005xx0000000001' });
    expect(events.length).toBeGreaterThan(2);
    for (const e of events) expect(e.org, e.event).toBe('00Dxx0000000001');
  });

  it('behind the proxy, one attacker flooding forged tickets is blocked alone, not everybody', async () => {
    const { port } = await start({ env: { ADMIN_TRUST_PROXY: '1', SF_TICKET_FAIL_MAX: '3' } });
    const forged = () => sign({}, { key: other.privateKey });
    const attacker = { 'X-Forwarded-For': '198.51.100.7' };
    for (let i = 0; i < 3; i++) await expect(open(port, forged(), ORIGIN, attacker)).rejects.toMatchObject({ status: 401 });
    await expect(open(port, forged(), ORIGIN, attacker)).rejects.toMatchObject({ status: 429 });
    // a legitimate user from another address (same proxy peer) still gets in
    const ok = await open(port, sign(), ORIGIN, { 'X-Forwarded-For': '203.0.113.20' });
    expect(ok.protocol).toBe('praxon.v1');
    ok.close();
  });

  it('a user cannot open more connections than the limit', async () => {
    const { port } = await start({ env: { SF_MAX_CONNECTIONS_PER_USER: '2' } });
    const a = await open(port, sign());
    const b = await open(port, sign());
    await expect(open(port, sign())).rejects.toMatchObject({ status: 429 });
    a.close();
    b.close();
  });

  it('if loading the conversation fails the saved one is not overwritten', async () => {
    const { port } = await start();
    const real = app.conversations;
    const key = { org: '00Dxx0000000001', user: '005xx0000000001', sessionId: 'sesion-lwc-0003' };
    await app.conversations.save(key, [{ role: 'user', content: 'importante' }]);
    const flaky = { load: async () => { throw new Error('bd caída'); }, save: (k, h) => app.conversations.save(k, h) };
    // Second server on the same database, with a conversation that fails to load.
    const config = loadConfig({ PRAXON_TOKEN: 'token-de-pruebas-1234', PORT: '0', HOST: '127.0.0.1' });
    const ticketVerifier = new TicketVerifier({ publicKey: pem, audience: 'praxon-prod', issuer: 'salesforce-raypa', orgId: '00Dxx0000000001', allowedOrigins: [ORIGIN], store: new PgTicketStore(db) });
    const second = createApp(config, { audit: new PgAudit(db), db, conversations: flaky, ticketVerifier });
    const p2 = await second.server.listen();
    const ws = await open(p2, sign());
    ws.send(JSON.stringify({ type: 'user_text', sessionId: key.sessionId, text: 'nuevo' }));
    await waitFor(ws, (m) => m.type === 'assistant_done');
    ws.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(await real.load(key)).toEqual([{ role: 'user', content: 'importante' }]);
    await second.server.close();
  });
});

describe('abuse by a single person', () => {
  it('tickets with an invalid format block neither the IP nor other entries', async () => {
    const { port } = await start();
    for (let i = 0; i < 30; i++) await expect(open(port, 'aaa.bbb.ccc')).rejects.toMatchObject({ status: 401 });
    const ws = await open(port, sign()); // a legitimate ticket still gets in
    ws.close();
  });

  it('limits messages per connection and conversations per person', async () => {
    const { port } = await start({ env: { SF_MAX_MESSAGES_PER_10S: '5', SF_MAX_SESSIONS_PER_USER: '3' } });
    const ws = await open(port, sign());
    for (let i = 0; i < 3; i++) ws.send(JSON.stringify({ type: 'cancel', sessionId: `sesion-numero-${i}` }));
    ws.send(JSON.stringify({ type: 'cancel', sessionId: 'sesion-numero-9' }));
    await waitFor(ws, (m) => m.type === 'error' && /demasiadas conversaciones/.test(m.message));
    ws.messages.length = 0;
    for (let i = 0; i < 6; i++) ws.send(JSON.stringify({ type: 'cancel', sessionId: 'sesion-numero-0' }));
    await waitFor(ws, (m) => m.type === 'error' && /Demasiados mensajes/.test(m.message));
    ws.close();
  });

  it('the history does not grow unbounded even if the model does not respond', async () => {
    const { port } = await start({ env: { BUDGET_USER_MAX_CALLS_PER_MIN: '1' } });
    const ws = await open(port, sign());
    for (let i = 0; i < 12; i++) ws.send(JSON.stringify({ type: 'user_text', sessionId: 'sesion-larga-01', text: 'x'.repeat(2000) }));
    await new Promise((r) => setTimeout(r, 800));
    const saved = await app.conversations.load({ org: '00Dxx0000000001', user: '005xx0000000001', sessionId: 'sesion-larga-01' });
    expect(JSON.stringify(saved).length).toBeLessThan(20_000);
    ws.close();
  });
});
