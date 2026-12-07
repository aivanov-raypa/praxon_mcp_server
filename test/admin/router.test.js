import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createHttpServer } from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdmin } from '../../src/admin/index.js';
import { hotp } from '../../src/admin/totp.js';
import { migrate } from '../../src/db/schema.js';
import { createServer } from '../../src/server/server.js';

const config = { ADMIN_ENCRYPTION_KEY: 'cd'.repeat(32), ADMIN_SESSION_MINUTES: 60, ADMIN_IDLE_MINUTES: 15, ADMIN_LOGIN_MAX_FAILURES: 5 };
const PASSWORD = 'a very long password 123';
let db;
let admin;
let secret;
let base;
let server;
let calls;
let session;

const routes = [
  { method: 'GET', path: '/admin/api/ping', handler: async () => ({ pong: true }) },
  { method: 'POST', path: '/admin/api/echo', handler: async ({ body }) => (calls.push(body), { status: 201, body: { got: body } }) },
];

beforeAll(async () => {
  db = new PGlite();
  await migrate(db);
  const uiDir = `${mkdtempSync(join(tmpdir(), 'praxon-ui-'))}/`;
  mkdirSync(`${uiDir}assets`);
  writeFileSync(`${uiDir}index.html`, '<!doctype html><title>Praxon</title><div id="root"></div>');
  writeFileSync(`${uiDir}assets/app-abc123.js`, 'export {};');
  writeFileSync(`${uiDir}secret.txt`, 'no');
  admin = createAdmin({ config, db, audit: { record: async () => {} }, routes, uiDir });
  secret = (await admin.auth.createAdmin({ email: 'ana@raypa.com', password: PASSWORD })).secret;
  server = createServer({ config: { PORT: 0, ASSISTANT_NAME: 'Praxon' }, orchestrator: {}, audit: { record: async () => {} }, admin: admin.router });
  await new Promise((r) => server.http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.http.address().port}`;
});
afterAll(async () => {
  await new Promise((r) => server.http.close(r));
  await db.close();
});

const code = () => hotp(secret, Math.floor(Date.now() / 30_000));
const json = (body, headers = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

async function login(over = {}) {
  const res = await fetch(`${base}/admin/api/login`, json({ email: 'ana@raypa.com', password: PASSWORD, code: code(), ...over }));
  return { res, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

describe('admin router', () => {
  it('serves the page with strict security headers and no data in it', async () => {
    const res = await fetch(`${base}/admin`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toContain('Praxon');
    const asset = await fetch(`${base}/admin/assets/app-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('javascript');
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect(asset.headers.get('content-security-policy')).toContain("font-src 'self'");
  });
  it('serves the single page for client-side routes, but never other files', async () => {
    for (const p of ['/admin/', '/admin/audit', '/admin/knowledge']) expect(await (await fetch(`${base}${p}`)).text()).toContain('Praxon');
    for (const p of ['/admin/secret.txt', '/admin/package.json', '/admin/assets/missing.js', '/admin/assets/../secret.txt', '/admin/%2e%2e/package.json']) expect((await fetch(`${base}${p}`)).status).toBe(404);
  });

  it('answers bad URLs with 400/404, never a 500', async () => {
    for (const p of ['/admin/assets/%2e%2e/.env', '/admin/assets/..%2findex.html', '/admin/assets/a%00.js', '/admin/assets/%E0%A4%A', '/admin/x%E0%A4%A', '/admin/assets']) expect([400, 404]).toContain((await fetch(`${base}${p}`)).status);
  });
  it('requires a session for the API and for unknown routes', async () => {
    expect((await fetch(`${base}/admin/api/me`)).status).toBe(401);
    expect((await fetch(`${base}/admin?x=1`)).status).toBe(200);
    expect((await fetch(`${base}/admin/api/ping`)).status).toBe(401);
    expect((await fetch(`${base}/admin/api/nope`, { headers: { cookie: 'praxon_admin=zzzzzzzzzzzzzzzzzzzzzzzz' } })).status).toBe(401);
  });

  it('logs in with an HttpOnly, SameSite=Strict cookie scoped to /admin', async () => {
    const { res, body, cookie } = await login();
    expect(res.status).toBe(200);
    const header = res.headers.get('set-cookie');
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=Strict/);
    expect(header).toMatch(/Path=\/admin/);
    expect(header).toMatch(/Secure/);
    expect(header).toMatch(/Max-Age=3[0-9]{3}/); // 60 minutes
    expect(body.csrf).toBeTruthy();
    expect(body.token).toBeUndefined();
    const me = await fetch(`${base}/admin/api/me`, { headers: { cookie } });
    expect((await me.json()).email).toBe('ana@raypa.com');
  });

  it('fails login with a generic message and requires JSON', async () => {
    const bad = await login({ password: 'wrong password here' });
    expect(bad.res.status).toBe(401);
    expect(bad.body.message).toBe('Credenciales no válidas.');
    expect(bad.cookie).toBeUndefined();
    const form = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a' });
    expect(form.status).toBe(415);
  });

  it('protects state-changing routes with the CSRF token and runs registered routes', async () => {
    const { body, cookie } = await login({ code: hotp(secret, Math.floor(Date.now() / 30_000) + 1) });
    session = { csrf: body.csrf, cookie };
    calls = [];
    expect((await fetch(`${base}/admin/api/echo`, json({ a: 1 }, { cookie }))).status).toBe(403);
    expect(calls).toEqual([]);
    const ok = await fetch(`${base}/admin/api/echo`, json({ a: 1 }, { cookie, 'X-CSRF-Token': body.csrf }));
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ got: { a: 1 } });
    expect(await (await fetch(`${base}/admin/api/ping`, { headers: { cookie } })).json()).toEqual({ pong: true });
  });

  it('rejects oversized bodies and closes the session on logout', async () => {
    const { csrf, cookie } = session; // a TOTP step can be used only once, so the session of the previous test is reused
    const big = await fetch(`${base}/admin/api/login`, json({ email: 'x'.repeat(5000) }));
    expect(big.status).toBe(413);
    const out = await fetch(`${base}/admin/api/logout`, json({}, { cookie, 'X-CSRF-Token': csrf }));
    expect(out.status).toBe(200);
    expect((await fetch(`${base}/admin/api/me`, { headers: { cookie } })).status).toBe(401);
  });

  it('uses the client address added by the trusted proxy, not what the client forges', async () => {
    const calls = [];
    const fake = { login: async ({ ip }) => (calls.push(ip), { token: 'x'.repeat(30), csrf: 'c', expiresAt: Date.now() + 60_000, email: 'a@b.c' }) };
    const { createAdminRouter } = await import('../../src/admin/router.js');
    const handle = createAdminRouter({ auth: fake, trustProxy: 1 });
    const http = createHttpServer((req, res) => handle(req, res));
    await new Promise((r) => http.listen(0, '127.0.0.1', r));
    try {
      await fetch(`http://127.0.0.1:${http.address().port}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '6.6.6.6, 203.0.113.9' }, body: '{}' });
    } finally {
      await new Promise((r) => http.close(r));
    }
    expect(calls).toEqual(['203.0.113.9']);
  });

  it('runs the two-step email flow over HTTP and reports the mode', async () => {
    const sent = [];
    const mailer = { send: async (m) => sent.push(m) };
    const mailDb = new PGlite();
    await migrate(mailDb);
    const a = createAdmin({ config: { ...config, ADMIN_2FA: 'email' }, db: mailDb, audit: { record: async () => {} }, mailer });
    await a.auth.createAdmin({ email: 'ana@raypa.com', password: PASSWORD });
    const s2 = createServer({ config: { PORT: 0, ASSISTANT_NAME: 'Praxon' }, orchestrator: {}, audit: { record: async () => {} }, admin: a.router });
    await new Promise((r) => s2.http.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${s2.http.address().port}/admin/api`;
    try {
      expect(await (await fetch(`${url}/mode`)).json()).toEqual({ secondFactor: 'email' });
      expect(await (await fetch(`${base}/admin/api/mode`)).json()).toEqual({ secondFactor: 'totp' });
      const step1 = await fetch(`${url}/login`, json({ email: 'ana@raypa.com', password: PASSWORD }));
      expect(step1.headers.get('set-cookie')).toBeNull(); // no session yet
      const { challenge } = await step1.json();
      await new Promise((r) => setTimeout(r, 30));
      const code = sent[0].text.match(/\b(\d{6})\b/)[1];
      expect((await fetch(`${url}/login/verify`, json({ challenge, code: code === '000000' ? '111111' : '000000' }))).status).toBe(401);
      const ok = await fetch(`${url}/login/verify`, json({ challenge, code }));
      // the failed attempt above spent one of the 5, the right code still works
      expect(ok.status).toBe(200);
      expect(ok.headers.get('set-cookie')).toMatch(/HttpOnly/);
      // verify does not exist in TOTP mode
      expect((await fetch(`${base}/admin/api/login/verify`, json({ challenge: 'x', code: '123456' }))).status).toBe(404);
    } finally {
      await new Promise((r) => s2.http.close(r));
      await mailDb.close();
    }
  });

  it('does not exist when the console is not configured', () => {
    expect(createAdmin({ config: {}, db, audit: {} })).toBeNull();
    expect(createAdmin({ config, db: null, audit: {} })).toBeNull();
  });
});
