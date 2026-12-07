import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PgAudit } from '../../src/audit/pg.js';
import { createAdmin } from '../../src/admin/index.js';
import { hotp } from '../../src/admin/totp.js';
import { migrate } from '../../src/db/schema.js';
import { ToolControl } from '../../src/tools/control.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { createServer } from '../../src/server/server.js';

const config = { ADMIN_ENCRYPTION_KEY: 'ab'.repeat(32), ADMIN_SESSION_MINUTES: 60, ADMIN_IDLE_MINUTES: 15, ADMIN_LOGIN_MAX_FAILURES: 5 };
let db;
let server;
let base;
let cookie;
let csrf;
const received = []; // PCM blocks the stand-in transcriber got
const asked = []; // user_text messages that reached the orchestrator

const orchestrator = {
  abortTurn: () => {},
  dropPending: () => {},
  cancel: async () => {},
  handleConfirm: async () => {},
  handleUserText: async (session, msg, emit) => {
    asked.push(msg);
    emit({ type: 'assistant_done' });
  },
};
// Stand-in for the transcriber: it keeps the audio and, when the person finishes, delivers a text.
const stt = {
  open: ({ onFinal, onClose }) => ({
    send: (pcm) => received.push(pcm),
    finish: () => {
      onFinal('qué tengo pendiente');
      onClose();
    },
    close: () => {},
  }),
};

const until = async (pred) => {
  for (let i = 0; i < 300 && !pred(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(pred()).toBe(true);
};

async function connect() {
  const res = await fetch(`${base}/admin/api/ws-ticket`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: '{}' });
  const { ticket } = await res.json();
  return new Promise((resolve, reject) => {
    const s = new WebSocket(`ws://127.0.0.1:${server.http.address().port}/ws`, ['praxon.v1', ticket]);
    s.messages = [];
    s.on('message', (m, binary) => !binary && s.messages.push(JSON.parse(m)));
    s.on('open', () => resolve(s));
    s.on('error', reject);
  });
}

beforeAll(async () => {
  db = new PGlite();
  await migrate(db);
  const audit = new PgAudit(db);
  const registry = new ToolRegistry().setControl(new ToolControl(null));
  const admin = createAdmin({ config, db, audit, registry, toolControl: new ToolControl(null), pause: { status: () => ({}) }, budget: { status: () => ({}) } });
  const ana = await admin.auth.createAdmin({ email: 'ana@raypa.com', password: 'a very long password 123' });
  server = createServer({ config: { PORT: 0, ASSISTANT_NAME: 'Praxon' }, orchestrator, audit, admin: admin.router, adminTickets: admin.tickets, stt, voice: { synthesize: async () => null } });
  await new Promise((r) => server.http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.http.address().port}`;
  const res = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'ana@raypa.com', password: 'a very long password 123', code: hotp(ana.secret, Math.floor(Date.now() / 30_000)) }) });
  csrf = (await res.json()).csrf;
  cookie = res.headers.get('set-cookie').split(';')[0];
});
afterAll(async () => {
  await server.close();
  await db.close();
});

describe('voice in the console chat', () => {
  it('lets an administrator dictate and ask for the answer as audio, like the app', async () => {
    const ws = await connect();
    await until(() => ws.messages.some((m) => m.type === 'capabilities'));
    expect(ws.messages.find((m) => m.type === 'capabilities')).toMatchObject({ stt: true, voice: true });

    ws.send(JSON.stringify({ type: 'stt_start' }));
    await new Promise((r) => setTimeout(r, 30));
    ws.send(Buffer.from([1, 2, 3, 4]));
    await until(() => received.length === 1);
    ws.send(JSON.stringify({ type: 'stt_stop' }));
    await until(() => ws.messages.some((m) => m.type === 'stt_final'));
    expect(ws.messages.find((m) => m.type === 'stt_final').text).toBe('qué tengo pendiente');

    ws.send(JSON.stringify({ type: 'user_text', sessionId: 'voz-prueba-1', text: 'hola', audio: 'mp3' }));
    await until(() => asked.length === 1);
    expect(asked[0].audio).toBe('mp3'); // the web gateway strips it; the console does not
    ws.close();
  });
});
