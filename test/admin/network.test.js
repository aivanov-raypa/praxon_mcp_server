import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { MemoryAudit, aggregateToolStats } from '../../src/audit/log.js';
import { ToolControl } from '../../src/tools/control.js';
import { buildMap, toolsOf, WINDOWS } from '../../src/admin/network.js';
import { mapRoutes } from '../../src/admin/routes/map.js';
import { defineTool } from '../../src/tools/registry.js';
import { setup } from '../support/helpers.js';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const call = (tool, minutesAgo, extra = {}) => ({ event: 'tool_call', tool, ts: new Date(NOW - minutesAgo * 60_000).toISOString(), ok: true, durationMs: 100, user: 'ana', risk: 'read', ...extra });
const checks = [
  { id: 'myraypa', nombre: 'MyRAYPA', estado: 'ok', detalle: 'Responde.', ms: 40 },
  { id: 'database', nombre: 'Base de datos', estado: 'ok', detalle: 'Responde.' },
  { id: 'salesforce', nombre: 'Salesforce', estado: 'configurado', detalle: 'Configurado.' },
];

describe('audit figures per tool', () => {
  it('counts calls, errors, writes, latency and users, and ignores other events and calls outside the window', () => {
    const rows = aggregateToolStats(
      [call('a_x', 10), call('a_x', 20, { ok: false, user: 'bo' }), call('a_x', 30, { risk: 'write', durationMs: 300 }), call('a_x', 99999), { event: 'tool_call_start', tool: 'a_x', ts: new Date(NOW).toISOString() }, call('b_y', 5)],
      { desde: NOW - 3_600_000, bucketMs: 1_800_000 },
    );
    const a = rows.find((r) => r.tool === 'a_x');
    expect(a).toMatchObject({ calls: 3, errors: 1, writes: 1, totalMs: 500, timed: 3, users: 2 });
    expect(a.buckets.reduce((n, b) => n + b.calls, 0)).toBe(3);
    expect(rows).toHaveLength(2);
  });

  it('MemoryAudit filters tail by tool', async () => {
    const audit = new MemoryAudit();
    await audit.record({ event: 'tool_call', tool: 'a_x', ok: true });
    await audit.record({ event: 'tool_call', tool: 'b_y', ok: true });
    expect(await audit.tail({ tools: ['b_y'] })).toHaveLength(1);
  });
});

describe('connection switch', () => {
  it('switches off every tool of the connector, keeps each tool\'s own switch, and survives a restart', async () => {
    const s = setup();
    const control = new ToolControl(null);
    s.registry.setControl(control);
    const [first, second] = toolsOf(s.registry, 'myraypa');
    await control.set(second.name, false);
    await control.setConnector('myraypa', false);
    expect(s.registry.isConnectorDisabled('myraypa')).toBe(true);
    expect(toolsOf(s.registry, 'myraypa').every((t) => s.registry.isDisabled(t.name))).toBe(true);
    await control.setConnector('myraypa', true);
    expect(s.registry.isDisabled(first.name)).toBe(false);
    expect(s.registry.isDisabled(second.name)).toBe(true);
  });
});

describe('map data', () => {
  it('builds nodes, links and traffic from the check, the registry and the audit', () => {
    const s = setup();
    const tool = toolsOf(s.registry, 'myraypa')[0].name;
    const stats = aggregateToolStats([call(tool, 10), call(tool, 20, { ok: false })], { desde: NOW - WINDOWS['24h'].ms, bucketMs: WINDOWS['24h'].bucketMs });
    const m = buildMap({ conexiones: checks, registry: s.registry, stats, now: NOW });
    const my = m.nodos.find((n) => n.id === 'myraypa');
    expect(my).toMatchObject({ tipo: 'sistema', estado: 'ok', conmutable: true, activa: true, trafico: { llamadas: 2, errores: 1 } });
    expect(my.trafico.serie.length).toBeGreaterThan(20);
    expect(m.nodos.find((n) => n.id === 'database')).toMatchObject({ tipo: 'servicio', conmutable: false });
    expect(m.nodos.filter((n) => n.tipo === 'entrada')).toHaveLength(3);
    expect(m.enlaces.find((l) => l.id === 'myraypa')).toMatchObject({ de: 'praxon', a: 'myraypa', llamadas: 2 });
    expect(m.resumen).toMatchObject({ llamadas: 2, errores: 1, desactivadas: 0 });
  });

  it('shows a switched-off connection as such and an unknown window falls back to 24h', async () => {
    const s = setup();
    const control = new ToolControl(null);
    s.registry.setControl(control);
    await control.setConnector('myraypa', false);
    const m = buildMap({ conexiones: checks, registry: s.registry, ventana: 'nunca', now: NOW });
    expect(m.ventana.id).toBe('24h');
    expect(m.nodos.find((n) => n.id === 'myraypa')).toMatchObject({ estado: 'desactivada', activa: false });
    expect(m.resumen.desactivadas).toBe(1);
  });
});

describe('map routes', () => {
  const run = (routes, method, path, args) => routes.find((r) => r.method === method && r.path === path).handler(args);

  it('toggles a connection auditing first, rejects unknown ones and bad bodies', async () => {
    const s = setup();
    const control = new ToolControl(null);
    s.registry.setControl(control);
    const routes = mapRoutes({ registry: s.registry, toolControl: control, audit: s.audit, connections: null });
    await run(routes, 'POST', '/admin/api/map/connection', { session: { email: 'a@raypa.es' }, body: { id: 'myraypa', enabled: false } });
    expect(s.audit.of('admin_connection_toggled').at(-1)).toMatchObject({ admin: 'a@raypa.es', target: 'myraypa', enabled: false });
    expect(control.isConnectorDisabled('myraypa')).toBe(true);
    await expect(run(routes, 'POST', '/admin/api/map/connection', { session: { email: 'a' }, body: { id: 'database', enabled: false } })).rejects.toMatchObject({ status: 404 });
    await expect(run(routes, 'POST', '/admin/api/map/connection', { session: { email: 'a' }, body: { id: 'myraypa', enabled: 'no' } })).rejects.toMatchObject({ status: 400 });
  });

  it('serves the map and the events of a connection', async () => {
    const s = setup();
    const tool = toolsOf(s.registry, 'myraypa')[0].name;
    await s.audit.record({ event: 'tool_call', tool, ok: true, durationMs: 5, user: 'ana', risk: 'read' });
    const routes = mapRoutes({ registry: s.registry, toolControl: new ToolControl(null), audit: s.audit, connections: { check: async () => ({ conexiones: checks }) } });
    const m = await run(routes, 'GET', '/admin/api/map', { query: new URLSearchParams('ventana=7d') });
    expect(m.ventana.id).toBe('7d');
    expect(m.nodos.find((n) => n.id === 'myraypa').trafico.llamadas).toBe(1);
    const ev = await run(routes, 'GET', '/admin/api/map/:id/events', { query: new URLSearchParams(), req: { params: { id: 'myraypa' } } });
    expect(ev.eventos).toHaveLength(1);
    await expect(run(routes, 'GET', '/admin/api/map/:id/events', { query: new URLSearchParams(), req: { params: { id: 'database' } } })).rejects.toMatchObject({ status: 404 });
  });
});

describe('events of a connection', () => {
  it('only carry what the page shows, never arguments, results or error texts', async () => {
    const s = setup();
    const tool = toolsOf(s.registry, 'myraypa')[0].name;
    await s.audit.record({ event: 'tool_call', tool, ok: false, user: 'ana', risk: 'read', durationMs: 5, args: { texto: 'secreto' }, result: 'dato personal', error: 'fallo interno' });
    const routes = mapRoutes({ registry: s.registry, toolControl: new ToolControl(null), audit: s.audit, connections: null });
    const r = await routes.find((x) => x.path.endsWith('/events')).handler({ query: new URLSearchParams(), req: { params: { id: 'myraypa' } } });
    expect(JSON.stringify(r)).not.toMatch(/secreto|dato personal|fallo interno/);
    expect(r.eventos[0]).toMatchObject({ tool, ok: false, user: 'ana' });
  });
});

describe('Praxon core', () => {
  it('its own tools are the core: not a node and they can never be switched off from the map', async () => {
    const s = setup();
    s.registry.registerConnector({ name: 'praxon', tools: [defineTool({ connector: 'praxon', name: 'recordar', risk: 'read', description: 'd', input: z.object({}), execute: async () => ({}) })] });
    const control = new ToolControl(null);
    s.registry.setControl(control);
    const m = buildMap({ conexiones: [], registry: s.registry, now: NOW });
    expect(m.nodos.some((n) => n.id === 'praxon')).toBe(false);
    expect(m.nucleo.herramientas.propias).toBe(1);
    expect(m.nucleo.herramientas.total).toBeGreaterThan(1);
    const routes = mapRoutes({ registry: s.registry, toolControl: control, audit: s.audit, connections: null });
    await expect(routes.find((r) => r.method === 'POST').handler({ session: { email: 'a' }, body: { id: 'praxon', enabled: false } })).rejects.toMatchObject({ status: 404 });
    expect(control.isConnectorDisabled('praxon')).toBe(false);
  });
});

describe('core figures', () => {
  it('carries the pause and the budget it was given', () => {
    const s = setup();
    const m = buildMap({ conexiones: [], registry: s.registry, now: NOW, pausa: { activa: true, motivo: 'prueba' }, budget: { pct: 80, nivel: 'aviso', gastoEur: 8, topeEur: 10, extra: 'no' } });
    expect(m.nucleo.pausa).toMatchObject({ activa: true });
    expect(m.nucleo.presupuesto).toEqual({ pct: 80, nivel: 'aviso', gastoEur: 8, topeEur: 10 });
  });
});
