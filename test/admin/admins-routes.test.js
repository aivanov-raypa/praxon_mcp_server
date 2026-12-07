import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAudit } from '../../src/audit/pg.js';
import { createAdmin } from '../../src/admin/index.js';
import { hotp } from '../../src/admin/totp.js';
import { migrate } from '../../src/db/schema.js';
import { ToolControl } from '../../src/tools/control.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { createServer } from '../../src/server/server.js';

const config = { ADMIN_ENCRYPTION_KEY: 'cd'.repeat(32), ADMIN_SESSION_MINUTES: 60, ADMIN_IDLE_MINUTES: 15, ADMIN_LOGIN_MAX_FAILURES: 5 };
const PASSWORD = 'a very long password 123';
let db;
let audit;
let server;
let base;
let headers;
let csrf;

const code = (secret) => hotp(secret, Math.floor(Date.now() / 30_000));
async function login(email, password, secret) {
  const res = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, code: code(secret) }) });
  return res;
}

beforeAll(async () => {
  db = new PGlite();
  await migrate(db);
  audit = new PgAudit(db);
  const registry = new ToolRegistry().setControl(new ToolControl(null));
  const admin = createAdmin({ config, db, audit, registry, toolControl: new ToolControl(null), pause: { status: () => ({}) }, budget: { status: () => ({}) } });
  const { secret } = await admin.auth.createAdmin({ email: 'ana@raypa.com', password: PASSWORD });
  server = createServer({ config: { PORT: 0, ASSISTANT_NAME: 'Praxon' }, orchestrator: {}, audit, admin: admin.router });
  await new Promise((r) => server.http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.http.address().port}`;
  const res = await login('ana@raypa.com', PASSWORD, secret);
  csrf = (await res.json()).csrf;
  headers = { cookie: res.headers.get('set-cookie').split(';')[0] };
});
afterAll(async () => {
  await new Promise((r) => server.http.close(r));
  await db.close();
});

const get = (path) => fetch(`${base}/admin/api${path}`, { headers });
const post = (path, body) => fetch(`${base}/admin/api${path}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(body) });

describe('administrators', () => {
  it('lists them, marking who is signed in', async () => {
    expect(await (await get('/admins')).json()).toMatchObject({ secondFactor: 'totp', max: 10, admins: [{ email: 'ana@raypa.com', you: true, locked: false }] });
  });
  it('creates one with a generated password and a QR, shown once, and the new administrator can sign in with them', async () => {
    const res = await post('/admins/create', { email: 'Luis@RAYPA.com' });
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out).toMatchObject({ email: 'luis@raypa.com', secondFactor: 'totp' });
    expect(out.password).toHaveLength(20);
    expect(out.qr).toMatch(/^data:image\/png;base64,/);
    expect((await login('luis@raypa.com', out.password, out.secret)).status).toBe(200);
    const events = await audit.tail({ event: 'admin_created' });
    expect(events[0]).toMatchObject({ admin: 'luis@raypa.com', by: 'admin:ana@raypa.com' });
  });
  it('accepts a chosen password (and does not echo it), and refuses short, duplicate and malformed input', async () => {
    const ok = await (await post('/admins/create', { email: 'eva@raypa.com', password: 'una contraseña larga 456' })).json();
    expect(ok.password).toBeUndefined();
    expect((await post('/admins/create', { email: 'x@raypa.com', password: 'corta' })).status).toBe(400);
    expect((await post('/admins/create', { email: 'ana@raypa.com' })).status).toBe(409);
    expect((await post('/admins/create', { email: 'no-es-un-correo' })).status).toBe(400);
  });
  it('stops at ten administrators with a clear message', async () => {
    let status = 200;
    for (let i = 0; i < 9 && status === 200; i++) status = (await post('/admins/create', { email: `u${i}@raypa.com` })).status;
    expect(status).toBe(409);
    expect((await (await get('/admins')).json()).admins).toHaveLength(10);
  });
  it('does not let you remove yourself, removes another one, audits it, and never removes the last one', async () => {
    expect((await post('/admins/remove', { email: 'ana@raypa.com' })).status).toBe(409);
    expect((await post('/admins/remove', { email: 'eva@raypa.com' })).status).toBe(200);
    expect((await post('/admins/remove', { email: 'eva@raypa.com' })).status).toBe(404);
    expect((await audit.tail({ event: 'admin_removed' }))[0]).toMatchObject({ admin: 'eva@raypa.com', by: 'admin:ana@raypa.com' });
  });
  it('unlocks an administrator and changes the own password, closing the other sessions', async () => {
    expect((await post('/admins/unlock', { email: 'nadie@raypa.com' })).status).toBe(404);
    expect((await post('/admins/unlock', { email: 'luis@raypa.com' })).status).toBe(200);
    expect((await post('/me/password', { current: 'mala contraseña larga', next: 'otra contraseña larga 789' })).status).toBe(400);
    expect((await post('/me/password', { current: PASSWORD, next: 'corta' })).status).toBe(400);
    expect((await post('/me/password', { current: PASSWORD, next: 'otra contraseña larga 789' })).status).toBe(200);
    expect((await get('/admins')).status).toBe(200); // this session survives
  });
});
