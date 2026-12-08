import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PgAudit } from '../../src/audit/pg.js';
import { createAdmin } from '../../src/admin/index.js';
import { hotp } from '../../src/admin/totp.js';
import { toMessages } from '../../src/admin/routes/conversations.js';
import { PgConversationStore } from '../../src/conversation/pg.js';
import { migrate } from '../../src/db/schema.js';
import { ToolControl } from '../../src/tools/control.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { createServer } from '../../src/server/server.js';

const config = { ADMIN_ENCRYPTION_KEY: 'ab'.repeat(32), ADMIN_SESSION_MINUTES: 60, ADMIN_IDLE_MINUTES: 15, ADMIN_LOGIN_MAX_FAILURES: 5 };
let db;
let server;
let admin;
let conversations;
let base;
const sessions = {};

// A stand-in for the model: it answers and leaves the exchange in the session history, as the real orchestrator does.
const orchestrator = {
  abortTurn: () => {},
  dropPending: () => {},
  cancel: async () => {},
  handleConfirm: async () => {},
  handleUserText: async (session, msg, emit) => {
    session.history.push({ role: 'user', content: msg.text }, { role: 'assistant', content: [{ type: 'text', text: `eco: ${msg.text}` }] });
    emit({ type: 'assistant_chunk', text: `eco: ${msg.text}` });
    emit({ type: 'assistant_done' });
  },
};

async function signIn(email, secret) {
  const res = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'a very long password 123', code: hotp(secret, Math.floor(Date.now() / 30_000)) }) });
  const body = await res.json();
  sessions[email] = { cookie: res.headers.get('set-cookie').split(';')[0], csrf: body.csrf };
}
const call = (email, path, body) =>
  fetch(`${base}/admin/api${path}`, body === undefined ? { headers: { cookie: sessions[email].cookie } } : { method: 'POST', headers: { cookie: sessions[email].cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': sessions[email].csrf }, body: JSON.stringify(body) });

async function chat(email, sessionId, text) {
  const { ticket } = await (await call(email, '/ws-ticket', {})).json();
  const url = `ws://127.0.0.1:${server.http.address().port}/ws`;
  const ws = await new Promise((resolve, reject) => {
    const s = new WebSocket(url, ['praxon.v1', ticket]);
    s.messages = [];
    s.on('message', (m) => s.messages.push(JSON.parse(m)));
    s.on('open', () => resolve(s));
    s.on('error', reject);
  });
  ws.send(JSON.stringify({ type: 'user_text', sessionId, text }));
  for (let i = 0; i < 300 && !ws.messages.some((m) => m.type === 'assistant_done'); i++) await new Promise((r) => setTimeout(r, 10));
  ws.close();
}
const settle = () => new Promise((r) => setTimeout(r, 150)); // the save runs right after the answer

beforeAll(async () => {
  db = new PGlite();
  await migrate(db);
  const audit = new PgAudit(db);
  conversations = new PgConversationStore(db);
  const registry = new ToolRegistry().setControl(new ToolControl(null));
  admin = createAdmin({ config, db, audit, registry, toolControl: new ToolControl(null), pause: { status: () => ({}) }, budget: { status: () => ({}) }, conversations });
  const ana = await admin.auth.createAdmin({ email: 'ana@raypa.com', password: 'a very long password 123' });
  const eva = await admin.auth.createAdmin({ email: 'eva@raypa.com', password: 'a very long password 123' });
  server = createServer({ config: { PORT: 0, ASSISTANT_NAME: 'Praxon' }, orchestrator, audit, admin: admin.router, adminTickets: admin.tickets, conversations });
  await new Promise((r) => server.http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.http.address().port}`;
  await signIn('ana@raypa.com', ana.secret);
  await signIn('eva@raypa.com', eva.secret);
});
afterAll(async () => {
  await server.close();
  await db.close();
});

describe('saved conversations of the console chat', () => {
  it('saves what an administrator says, lists it with a title and gives it back to show', async () => {
    await chat('ana@raypa.com', 'sesion-de-ana-1', '¿Qué tengo pendiente hoy?');
    await settle();
    const list = await (await call('ana@raypa.com', '/conversations')).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ sessionId: 'sesion-de-ana-1', title: '¿Qué tengo pendiente hoy?' });
    const open = await (await call('ana@raypa.com', '/conversations/open?sessionId=sesion-de-ana-1')).json();
    expect(open.messages).toEqual([{ role: 'user', text: '¿Qué tengo pendiente hoy?' }, { role: 'assistant', text: 'eco: ¿Qué tengo pendiente hoy?' }]);
  });

  it('continues the same conversation in a new connection (it survives a restart of the page)', async () => {
    await chat('ana@raypa.com', 'sesion-de-ana-1', 'y mañana?');
    await settle();
    const open = await (await call('ana@raypa.com', '/conversations/open?sessionId=sesion-de-ana-1')).json();
    expect(open.messages.map((m) => m.text)).toEqual(['¿Qué tengo pendiente hoy?', 'eco: ¿Qué tengo pendiente hoy?', 'y mañana?', 'eco: y mañana?']);
  });

  it('never shows or deletes another administrator\'s conversation', async () => {
    expect((await (await call('eva@raypa.com', '/conversations')).json()).items).toEqual([]);
    expect((await (await call('eva@raypa.com', '/conversations/open?sessionId=sesion-de-ana-1')).json()).messages).toEqual([]);
    expect((await call('eva@raypa.com', '/conversations/delete', { sessionId: 'sesion-de-ana-1' })).status).toBe(404);
    expect((await (await call('ana@raypa.com', '/conversations')).json()).items).toHaveLength(1);
  });

  it('rejects a malformed conversation id and deletes your own', async () => {
    expect((await call('ana@raypa.com', '/conversations/open?sessionId=x')).status).toBe(400);
    expect((await call('ana@raypa.com', '/conversations/delete', { sessionId: 'sesion-de-ana-1' })).status).toBe(200);
    expect((await (await call('ana@raypa.com', '/conversations')).json()).items).toEqual([]);
  });

  it('turns a history into messages without tool calls or their results', () => {
    expect(
      toMessages([
        { role: 'user', content: 'hola' },
        { role: 'assistant', content: [{ type: 'text', text: 'voy' }, { type: 'tool_use', id: 't', name: 'x', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'datos internos' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'listo' }] },
      ]),
    ).toEqual([{ role: 'user', text: 'hola' }, { role: 'assistant', text: 'voy' }, { role: 'assistant', text: 'listo' }]);
  });

  it('brings back the record links a tool result kept, only for anchors the answer contains and only https', () => {
    const result = (links) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: JSON.stringify({ listo: true, bloques_mostrados: 1, enlaces_guardados: links }) }] });
    const msgs = toMessages([
      { role: 'user', content: 'dame el enlace' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'salesforce_open_record', input: {} }] },
      result([{ texto: '00036958', titulo: 'Caso 00036958', url: 'https://x.my.salesforce.com/lightning/r/Case/500AAA/view' }, { texto: '999', url: 'https://x.my.salesforce.com/a' }, { texto: '00036958', url: 'javascript:alert(1)' }]),
      { role: 'assistant', content: [{ type: 'text', text: 'El caso 00036958 está abierto' }] },
    ]);
    expect(msgs[1]).toEqual({ role: 'assistant', text: 'El caso 00036958 está abierto', links: [{ texto: '00036958', url: 'https://x.my.salesforce.com/lightning/r/Case/500AAA/view', titulo: 'Caso 00036958' }] });
  });
});
