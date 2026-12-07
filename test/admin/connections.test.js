import { describe, expect, it, vi } from 'vitest';
import { createConnections } from '../../src/admin/connections.js';
import { connectionRoutes } from '../../src/admin/routes/connections.js';
import { alertRoutes } from '../../src/admin/routes/alerts.js';
import { AlertService } from '../../src/alerts/alerts.js';

const http = { MYRAYPA_MODE: 'http', MODEL_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k', ELEVENLABS_API_KEY: 'e', GOOGLE_MODE: 'http', SF_TICKET_PUBLIC_KEY: 'pk', RAG_ENABLED: true };
const by = (r) => Object.fromEntries(r.conexiones.map((c) => [c.id, c]));

describe('state of the connections', () => {
  it('probes what is cheap and safe, and only reads the configuration of the rest', async () => {
    const myraypa = { listProjects: vi.fn(async () => []) };
    const githubReader = { ping: vi.fn(async () => true) };
    const db = { query: vi.fn(async () => ({})) };
    const alerts = new AlertService({ mailer: { send: async () => {} }, to: ['a@b.c', 'd@e.f'] });
    const r = by(await createConnections({ config: http, db, myraypa, githubReader, alerts }).check());
    expect(r.myraypa).toMatchObject({ estado: 'ok' });
    expect(r.github).toMatchObject({ estado: 'ok' });
    expect(r.database).toMatchObject({ estado: 'ok' });
    for (const id of ['salesforce', 'model', 'voice', 'google', 'rag', 'alerts']) expect(r[id].estado).toBe('configurado'); // never "ok": nothing was called
    expect(r.alerts.detalle).toContain('2');
    expect(r.model.detalle).not.toContain('k'.repeat(2) + 'x'); // no secret in any detail
  });

  it('says so when it is simulated or not configured', async () => {
    const r = by(await createConnections({ config: { MYRAYPA_MODE: 'fake', MODEL_PROVIDER: 'scripted', GOOGLE_MODE: 'off' } }).check());
    expect(r.myraypa.estado).toBe('simulado');
    expect(r.model.estado).toBe('simulado');
    expect(r.google.estado).toBe('sin_configurar');
    expect(r.database.estado).toBe('sin_configurar');
    expect(r.github.estado).toBe('sin_configurar');
    expect(r.alerts.estado).toBe('sin_configurar');
    expect(r.voice.estado).toBe('sin_configurar');
  });

  it('a failing system is an error with a generic reason: the raw message never reaches the page', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const myraypa = { listProjects: async () => Promise.reject(Object.assign(new Error('connect ECONNREFUSED https://interno.raypa.example/api?token=SECRETO'), { status: 502 })) };
    const db = { query: async () => Promise.reject(new Error('password authentication failed for user "praxon" at 10.0.0.5')) };
    const r = by(await createConnections({ config: http, myraypa, db }).check());
    expect(r.myraypa).toMatchObject({ estado: 'error', detalle: 'Responde con un error (502).' });
    expect(r.database).toMatchObject({ estado: 'error', detalle: 'No se puede conectar.' });
    expect(JSON.stringify(r)).not.toMatch(/SECRETO|10\.0\.0\.5|password/);
    expect(spy).toHaveBeenCalled(); // the detail goes to the server log
    spy.mockRestore();
  });

  it('a system that does not answer in time is an error and does not hold up the rest', async () => {
    vi.useFakeTimers();
    try {
      const myraypa = { listProjects: () => new Promise(() => {}) };
      const pending = createConnections({ config: http, myraypa, db: { query: async () => ({}) } }).check();
      await vi.advanceTimersByTimeAsync(5_100);
      const r = by(await pending);
      expect(r.myraypa).toMatchObject({ estado: 'error', detalle: 'No responde: tiempo agotado.' });
      expect(r.database.estado).toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reuses a recent reading, and several simultaneous requests make one round of calls', async () => {
    let t = 1_000;
    const myraypa = { listProjects: vi.fn(async () => []) };
    const c = createConnections({ config: http, myraypa, now: () => t });
    await Promise.all([c.check(), c.check(), c.check()]);
    expect(myraypa.listProjects).toHaveBeenCalledTimes(1);
    t += 2_000;
    await c.check({ force: true }); // pressed "Comprobar ahora" right after: still the same reading
    expect(myraypa.listProjects).toHaveBeenCalledTimes(1);
    t += 2_000;
    await c.check({ force: true });
    expect(myraypa.listProjects).toHaveBeenCalledTimes(2);
    t += 16_000;
    await c.check();
    expect(myraypa.listProjects).toHaveBeenCalledTimes(3);
  });

  it('the route returns the reading, forcing it only with ?refresh=1', async () => {
    const check = vi.fn(async () => ({ at: Date.parse('2026-12-07T10:00:00Z'), conexiones: [{ id: 'x' }] }));
    const [route] = connectionRoutes({ connections: { check } });
    expect(route).toMatchObject({ method: 'GET', path: '/admin/api/connections' });
    expect(await route.handler({ query: new URLSearchParams('') })).toEqual({ comprobado: '2026-12-07T10:00:00.000Z', conexiones: [{ id: 'x' }] });
    await route.handler({ query: new URLSearchParams('refresh=1') });
    expect(check.mock.calls.map((c) => c[0])).toEqual([{ force: false }, { force: true }]);
    expect(connectionRoutes({ connections: null })).toEqual([]);
  });
});

describe('alerts for the bell', () => {
  it('the service says when the last alert was raised, so the bell knows when to look again', () => {
    let t = 5_000;
    const alerts = new AlertService({ mailer: null, to: [], now: () => t });
    expect(alerts.lastRaisedAt).toBe(0);
    alerts.observe({ event: 'pause_on' });
    expect(alerts.lastRaisedAt).toBe(5_000);
  });

  it('returns the raised alerts newest first, the rules and how many addresses get the email', async () => {
    const alerts = new AlertService({ mailer: { send: async () => {} }, to: ['secreto@raypa.example'] });
    const tail = vi.fn(async () => [
      { ts: '2026-12-07T09:00:00.000Z', event: 'alert_raised', rule: 'pause', title: 'Pausa', count: 1, windowMinutes: 1, emailed: true, last: { event: 'pause_on' } },
      { ts: '2026-12-07T11:00:00.000Z', event: 'alert_raised', rule: 'budget', title: 'Tope', count: 1, windowMinutes: 1, skipped: 2, emailed: false },
    ]);
    const [route] = alertRoutes({ audit: { tail }, alerts });
    const r = await route.handler({});
    expect(tail).toHaveBeenCalledWith({ event: 'alert_raised', limit: 30 });
    expect(r.recientes.map((a) => a.regla)).toEqual(['budget', 'pause']);
    expect(r.recientes[0]).toMatchObject({ omitidos: 2, enviado: false });
    expect(r.correo).toEqual({ activo: true, destinos: 1 });
    expect(r.reglas.length).toBeGreaterThan(5);
    expect(JSON.stringify(r)).not.toContain('secreto@');
    expect(alertRoutes({ audit: { tail }, alerts: null })).toEqual([]);
  });
});
