import { PGlite } from '@electric-sql/pglite';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAudit } from '../../src/audit/pg.js';
import { createAdmin } from '../../src/admin/index.js';
import { hotp } from '../../src/admin/totp.js';
import { migrate } from '../../src/db/schema.js';
import { PauseSwitch } from '../../src/safety/pause.js';
import { ToolControl } from '../../src/tools/control.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { createServer } from '../../src/server/server.js';

const config = { ADMIN_ENCRYPTION_KEY: 'ef'.repeat(32), ADMIN_SESSION_MINUTES: 60, ADMIN_IDLE_MINUTES: 15, ADMIN_LOGIN_MAX_FAILURES: 5 };
let db;
let audit;
let toolControl;
let pause;
let server;
let base;
let headers;
let csrf;

beforeAll(async () => {
  db = new PGlite();
  await migrate(db);
  audit = new PgAudit(db);
  const registry = new ToolRegistry().setControl((toolControl = new ToolControl(null)));
  registry.registerConnector({
    name: 'salesforce',
    tools: [
      { name: 'salesforce_get_case', risk: 'read', description: 'Reads a case', input: z.object({}), execute: async () => ({}) },
      { name: 'salesforce_update_case', risk: 'write', description: 'Updates a case', input: z.object({}), summarize: () => 'x', execute: async () => ({}) },
    ],
  });
  pause = new PauseSwitch(null, { audit });
  const admin = createAdmin({ config, db, audit, registry, toolControl, pause, budget: { status: () => ({ topeEur: 10, gastoEur: 1, pct: 10, nivel: 'ok', llamadas: { minuto: 0, hora: 0 } }) } });
  const { secret } = await admin.auth.createAdmin({ email: 'ana@raypa.com', password: 'a very long password 123' });
  server = createServer({ config: { PORT: 0, ASSISTANT_NAME: 'Praxon' }, orchestrator: {}, audit, admin: admin.router });
  await new Promise((r) => server.http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.http.address().port}`;
  const res = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'ana@raypa.com', password: 'a very long password 123', code: hotp(secret, Math.floor(Date.now() / 30_000)) }) });
  csrf = (await res.json()).csrf;
  headers = { cookie: res.headers.get('set-cookie').split(';')[0] };
});
afterAll(async () => {
  await new Promise((r) => server.http.close(r));
  await db.close();
});

const get = (path) => fetch(`${base}/admin/api${path}`, { headers });
const post = (path, body) => fetch(`${base}/admin/api${path}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(body) });

describe('audit viewer', () => {
  it('filters, caps the limit, returns newest first and audits its own use', async () => {
    await audit.record({ event: 'tool_call', org: 'org1', user: 'u1', tool: 'salesforce_get_case' });
    await audit.record({ event: 'user_text', org: 'org2', user: 'u2', text: 'hola' });
    const all = (await (await get('/audit?limit=9999')).json());
    expect(all.limit).toBe(200);
    expect(all.events[0].ts >= all.events.at(-1).ts).toBe(true);
    const byOrg = (await (await get('/audit?org=org1')).json()).events;
    expect(byOrg.every((e) => e.org === 'org1')).toBe(true);
    expect(byOrg).toHaveLength(1);
    expect((await (await get('/audit?event=user_text')).json()).events).toHaveLength(1);
    const viewed = (await audit.tail({ event: 'admin_audit_viewed' })).at(-1);
    expect(viewed).toMatchObject({ admin: 'ana@raypa.com' });
  });
  it('rejects an invalid date and treats filters as data (no SQL injection)', async () => {
    expect((await get('/audit?desde=nonsense')).status).toBe(400);
    const res = await get(`/audit?user=${encodeURIComponent("x' or '1'='1")}`);
    expect((await res.json()).events).toEqual([]);
  });
});

describe('tools', () => {
  it('lists the tools with their state', async () => {
    const { tools } = await (await get('/tools')).json();
    expect(tools.map((t) => [t.name, t.risk, t.enabled])).toEqual([['salesforce_get_case', 'read', true], ['salesforce_update_case', 'write', true]]);
  });
  it('switches a tool off and on, audits it and validates the input', async () => {
    expect((await post('/tools/toggle', { name: 'salesforce_update_case', enabled: false })).status).toBe(200);
    expect(toolControl.isDisabled('salesforce_update_case')).toBe(true);
    expect((await (await get('/tools')).json()).tools[1].enabled).toBe(false);
    await post('/tools/toggle', { name: 'salesforce_update_case', enabled: true });
    expect(toolControl.isDisabled('salesforce_update_case')).toBe(false);
    expect((await audit.tail({ event: 'admin_tool_toggled' })).map((e) => e.enabled)).toEqual([true, false]); // newest first
    expect((await post('/tools/toggle', { name: 'does_not_exist', enabled: false })).status).toBe(404);
    expect((await post('/tools/toggle', { name: 'salesforce_get_case', enabled: 'no' })).status).toBe(400);
    expect((await post('/tools/toggle', { enabled: false })).status).toBe(400);
  });
});

describe('status and pause', () => {
  it('reports the state and engages and releases the pause with the admin identity', async () => {
    let s = await (await get('/status')).json();
    expect(s).toMatchObject({ pause: null, tools: { total: 2, disabled: 0 }, budget: { nivel: 'ok' } });
    expect((await post('/pause', { on: true, motivo: 'incident' })).status).toBe(200);
    s = await (await get('/status')).json();
    expect(s.pause).toMatchObject({ por: 'admin:ana@raypa.com', motivo: 'incident' });
    expect((await post('/pause', { on: false })).status).toBe(200);
    expect((await (await get('/status')).json()).pause).toBeNull();
    expect((await audit.tail({ event: 'pause_on' })).at(-1)).toMatchObject({ user: 'admin:ana@raypa.com' });
    expect((await post('/pause', { on: 'yes' })).status).toBe(400);
  });
});

describe('ui files', () => {
  it.each(['app', 'lib', 'status', 'audit', 'tools'])('serves %s.js', async (name) => {
    const res = await fetch(`${base}/admin/${name}.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('javascript');
  });
  it('does not serve anything outside the fixed list (no path traversal)', async () => {
    for (const p of ['/admin/../package.json', '/admin/%2e%2e/package.json', '/admin/store.js', '/admin/ui/index.html']) expect((await fetch(`${base}${p}`)).status).toBe(404);
  });
});
