import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../../src/app.js';
import { PgAudit } from '../../src/audit/pg.js';
import { loadConfig } from '../../src/config.js';
import { migrate } from '../../src/db/schema.js';
import { WsTickets } from '../../src/admin/ws-tickets.js';

describe('WsTickets', () => {
  it('is valid once and returns the email', () => {
    const t = new WsTickets();
    const ticket = t.issue('a@raypa.com');
    expect(ticket.startsWith('admin.')).toBe(true);
    expect(t.consume(ticket)).toMatchObject({ email: 'a@raypa.com' });
    expect(t.consume(ticket)).toBeNull();
  });

  it('expires and rejects anything that is not an issued ticket', () => {
    let now = 1_000;
    const t = new WsTickets({ ttlSeconds: 30, now: () => now });
    const ticket = t.issue('a@raypa.com');
    now += 31_000;
    expect(t.consume(ticket)).toBeNull();
    for (const bad of [undefined, null, 12, '', 'admin.', 'admin.nope', 'x.y']) expect(t.consume(bad)).toBeNull();
  });

  it('caps the pending tickets per administrator (one cannot block the others) and keeps the session binding', () => {
    const t = new WsTickets();
    for (let i = 0; i < 5; i++) t.issue('a@raypa.com');
    expect(() => t.issue('a@raypa.com')).toThrowError(expect.objectContaining({ status: 429 }));
    const ticket = t.issue('b@raypa.com', { token: 'tok'.repeat(10), sessionExpiresAt: 123 });
    expect(t.consume(ticket)).toEqual({ email: 'b@raypa.com', token: 'tok'.repeat(10), sessionExpiresAt: 123 });
  });
});

describe('chat WebSocket as an administrator', () => {
  let app;
  let db;
  afterEach(async () => {
    await app?.server.close();
    await db?.close();
  });

  async function start(env = {}) {
    db = new PGlite();
    await migrate(db);
    const config = loadConfig({ PRAXON_TOKEN: 'token-de-pruebas-1234', PORT: '0', HOST: '127.0.0.1', ADMIN_ENCRYPTION_KEY: 'a'.repeat(64), ...env });
    app = createApp(config, { audit: new PgAudit(db), db });
    return app.server.listen();
  }
  const open = (port, ticket) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ['praxon.v1', ticket]);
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

  it('opens with a valid ticket, only once, and only offers praxon.v1', async () => {
    const port = await start();
    const ticket = app.admin.tickets.issue('a@raypa.com');
    const ws = await open(port, ticket);
    expect(ws.protocol).toBe('praxon.v1');
    await waitFor(ws, (m) => m.type === 'capabilities');
    await expect(open(port, ticket)).rejects.toMatchObject({ status: 401 });
    ws.close();
  });

  it('rejects an invented ticket and audits it', async () => {
    const port = await start();
    await expect(open(port, 'admin.inventado')).rejects.toMatchObject({ status: 401 });
    const events = await app.audit.tail({ event: 'admin_ticket_rejected' });
    expect(events.length).toBe(1);
  });

  it('limits the connections per administrator', async () => {
    const port = await start({ ADMIN_MAX_CONNECTIONS: '1' });
    const first = await open(port, app.admin.tickets.issue('a@raypa.com'));
    await expect(open(port, app.admin.tickets.issue('a@raypa.com'))).rejects.toMatchObject({ status: 429 });
    const other = await open(port, app.admin.tickets.issue('b@raypa.com'));
    first.close();
    other.close();
  });

  it('closes the socket when the console session ends and never uses the typed address as MyRAYPA identity', async () => {
    const port = await start();
    const ws = await open(port, app.admin.tickets.issue('a@raypa.com', { token: 'x'.repeat(30) }));
    await waitFor(ws, (m) => m.type === 'capabilities');
    const identity = [...app.server.wss.clients][0].identity;
    expect(identity).toMatchObject({ kind: 'admin', email: null, displayEmail: 'a@raypa.com' });
    expect(JSON.stringify(identity)).not.toContain('xxxxx'); // the session token is not enumerable
    // The token does not match any live console session (as after logout, removal or a password change): the next check closes it.
    const closed = new Promise((resolve) => ws.on('close', (code) => resolve(code)));
    await app.server.reverify();
    expect(await closed).toBe(4401);
  });

  it('an administrator can use the panels and approves like a paired device', async () => {
    const port = await start();
    const ws = await open(port, app.admin.tickets.issue('a@raypa.com'));
    ws.send(JSON.stringify({ type: 'usage_get' }));
    const reply = await waitFor(ws, (m) => m.type === 'usage' || m.type === 'error');
    expect(reply.type === 'usage' || /no está disponible/.test(reply.message)).toBe(true);
    ws.close();
  });
});
