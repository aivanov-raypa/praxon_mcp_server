import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PgAudit } from '../../src/audit/pg.js';
import { createAdmin } from '../../src/admin/index.js';
import { hotp } from '../../src/admin/totp.js';
import { migrate } from '../../src/db/schema.js';
import { ToolControl } from '../../src/tools/control.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { createServer } from '../../src/server/server.js';

const config = { ADMIN_ENCRYPTION_KEY: 'ab'.repeat(32), ADMIN_SESSION_MINUTES: 60, ADMIN_IDLE_MINUTES: 15, ADMIN_LOGIN_MAX_FAILURES: 5 };
const SHA = 'a'.repeat(40);

class PanelError extends Error {
  name = 'PanelError';
}
const panels = {
  get: vi.fn(async ({ panel, filtros }) => {
    if (panel === 'memoria' && filtros.boom) throw new PanelError('Tu usuario no tiene permiso para ver este panel.');
    return { type: 'panel', panel, titulo: panel, secciones: [], filtros };
  }),
  action: vi.fn(async () => ({ ok: true, mensaje: 'Hecho.' })),
};
const usage = { get: vi.fn(async ({ refresh }) => ({ generado: '2026-12-07T10:00:00Z', refresh })) };
const agents = {
  canMerge: true,
  canRequestChanges: true,
  canCancel: true,
  canClosePull: false,
  list: vi.fn(async () => [{ runId: 'r1' }]),
  history: vi.fn(async ({ limit }) => [{ limit }]),
  diff: vi.fn(async (runId) => (runId === 'bad' ? Promise.reject(new Error('sin diff')) : { files: [] })),
  merge: vi.fn(async () => ({ ok: true })),
  cancel: vi.fn(async () => ({ ok: true })),
  requestChanges: vi.fn(async () => ({ ok: true })),
};
const triage = {
  view: vi.fn(() => ({ type: 'proposals', pendientes: 2 })),
  run: vi.fn(async () => ({})),
  decide: vi.fn(async () => ({ ok: true, estado: 'aplicada' })),
  decideGroup: vi.fn(async () => ({ ok: true })),
};

let db;
let server;
let base;
let headers;
let csrf;

async function start(services) {
  db = new PGlite();
  await migrate(db);
  const audit = new PgAudit(db);
  const registry = new ToolRegistry().setControl(new ToolControl(null));
  const admin = createAdmin({ config, db, audit, registry, toolControl: new ToolControl(null), pause: { status: () => ({}) }, budget: { status: () => ({}) }, ...services });
  const { secret } = await admin.auth.createAdmin({ email: 'ana@raypa.com', password: 'a very long password 123' });
  server = createServer({ config: { PORT: 0, ASSISTANT_NAME: 'Praxon' }, orchestrator: {}, audit, admin: admin.router });
  await new Promise((r) => server.http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.http.address().port}`;
  const res = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'ana@raypa.com', password: 'a very long password 123', code: hotp(secret, Math.floor(Date.now() / 30_000)) }) });
  csrf = (await res.json()).csrf;
  headers = { cookie: res.headers.get('set-cookie').split(';')[0] };
}
async function stop() {
  await new Promise((r) => server.http.close(r));
  await db.close();
}
const get = (path) => fetch(`${base}/admin/api${path}`, { headers });
const post = (path, body, extra = {}) => fetch(`${base}/admin/api${path}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...extra }, body: JSON.stringify(body) });

describe('assistant sections in the console', () => {
  beforeAll(() => start({ panels, usage, agents, triage }));
  afterAll(stop);

  it('issues one-time chat tickets, bound to the console session, and limits how many can be pending', async () => {
    const first = await (await post('/ws-ticket')).json();
    expect(first.ticket).toMatch(/^admin\./);
    for (let i = 0; i < 4; i++) expect((await post('/ws-ticket')).status).toBe(200);
    expect((await post('/ws-ticket')).status).toBe(429);
    expect((await fetch(`${base}/admin/api/ws-ticket`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(403); // no CSRF token
  });

  it('serves only the panels that have no page of their own, with the filters, acting as the signed-in administrator', async () => {
    expect((await get('/panel?panel=hoy')).status).toBe(200);
    expect((await get('/panel?panel=audit')).status).toBe(400);
    const r = await (await get('/panel?panel=devices&f.estado=ok&x=1')).json();
    expect(r.filtros).toEqual({ estado: 'ok' });
    const identity = panels.get.mock.calls.at(-1)[1];
    expect(identity).toMatchObject({ kind: 'admin', user: 'admin:ana@raypa.com', email: null, displayEmail: 'ana@raypa.com' });
  });
  it('turns a refused panel into a clear 400', async () => {
    const res = await get('/panel?panel=memoria&f.boom=1');
    expect(res.status).toBe(400);
    expect((await res.json()).message).toMatch(/permiso/);
  });
  it('validates panel actions and requires the CSRF token', async () => {
    expect((await post('/panel/action', { panel: 'memoria', accion: 'borrar_nota', id: 'n1' })).status).toBe(200);
    expect((await post('/panel/action', { panel: 'tools', accion: 'x', id: 'y' })).status).toBe(400);
    expect((await post('/panel/action', { panel: 'memoria', accion: '', id: 'y' })).status).toBe(400);
    expect((await post('/panel/action', { panel: 'memoria', accion: 'x', id: 'y' }, { 'X-CSRF-Token': 'otro' })).status).toBe(403);
  });
  it('reads consumption, and refresh=1 skips the cache', async () => {
    expect((await (await get('/usage?refresh=1')).json()).refresh).toBe(true);
    expect((await (await get('/usage')).json()).refresh).toBe(false);
  });
  it('explains, instead of "Error interno", when MyRAYPA or GitHub cannot be reached', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    agents.list.mockRejectedValueOnce(new Error('fetch failed'));
    agents.history.mockRejectedValueOnce(new Error('connect ETIMEDOUT 10.0.0.1:443'));
    const list = await get('/agents');
    expect(list.status).toBe(502);
    expect((await list.json()).message).toMatch(/MyRAYPA o a GitHub/);
    const history = await get('/agents/history');
    expect(history.status).toBe(502);
    expect(JSON.stringify(await history.json())).not.toContain('10.0.0.1'); // the cause goes to the server log, not to the screen
    agents.requestChanges.mockRejectedValueOnce(new Error('fetch failed'));
    expect((await post('/agents/changes', { runId: 'r1', feedback: 'Añade tests' })).status).toBe(502);
    quiet.mockRestore();
  });

  it('lists agents with what can be done, history with a bounded limit, and a diff error as data', async () => {
    expect(await (await get('/agents')).json()).toMatchObject({ canMerge: true, canClosePull: false, items: [{ runId: 'r1' }] });
    expect((await (await get('/agents/history?limit=9999')).json()).items[0].limit).toBe(100);
    expect(await (await get('/agents/diff?runId=bad')).json()).toEqual({ error: 'sin diff' });
  });
  it('merges only with a full SHA and a PR number, as the administrator, and validates cancel and changes', async () => {
    expect((await post('/agents/merge', { runId: 'r1', sha: 'abc', numero: 4 })).status).toBe(400);
    expect((await post('/agents/merge', { runId: 'r1', sha: SHA, numero: '4' })).status).toBe(400);
    expect((await post('/agents/merge', { runId: 'r1', sha: SHA, numero: 4 })).status).toBe(200);
    expect(agents.merge).toHaveBeenCalledWith({ runId: 'r1', sha: SHA, numero: 4, user: 'admin:ana@raypa.com' });
    expect((await post('/agents/cancel', { runId: 'r1', cerrarPr: true })).status).toBe(400);
    expect((await post('/agents/cancel', { runId: 'r1', cerrarPr: true, numero: 4 })).status).toBe(200);
    expect(agents.cancel).toHaveBeenLastCalledWith({ runId: 'r1', user: 'admin:ana@raypa.com', numero: 4, cerrarPr: true });
    expect((await post('/agents/changes', { runId: 'r1', feedback: '   ' })).status).toBe(400);
    expect((await post('/agents/changes', { runId: 'r1', feedback: 'Añade tests' })).status).toBe(200);
  });
  it('runs the review and decides proposals, answering with the refreshed list', async () => {
    expect((await (await get('/proposals')).json()).pendientes).toBe(2);
    expect((await post('/proposals/run', {})).status).toBe(200);
    expect(triage.run).toHaveBeenCalledWith({ user: 'admin:ana@raypa.com', trigger: 'manual' });
    expect((await post('/proposals/decision', { briefingId: 'b', actionId: 'a', accepted: 'si' })).status).toBe(400);
    expect(await (await post('/proposals/decision', { briefingId: 'b', actionId: 'a', accepted: true })).json()).toMatchObject({ ok: true, view: { pendientes: 2 } });
    expect((await post('/proposals/group', { briefingId: 'b', grupo: 'g', aprobar: 'a' })).status).toBe(400);
    expect((await post('/proposals/group', { briefingId: 'b', grupo: 'g', aprobar: ['a1'] })).status).toBe(200);
  });
});

describe('assistant sections that are not configured', () => {
  beforeAll(() => start({}));
  afterAll(stop);
  it('answer 501 with a message instead of failing', async () => {
    for (const path of ['/panel?panel=hoy', '/usage', '/agents', '/proposals']) {
      const res = await get(path);
      expect(res.status, path).toBe(501);
      expect((await res.json()).message).toMatch(/\S/);
    }
  });
});
