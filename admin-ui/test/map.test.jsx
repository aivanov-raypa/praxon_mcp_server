import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { layout, percent, route, strokeFor } from '../src/mapLayout.js';

const routes = {};
vi.mock('../src/api.js', () => {
  const miss = () => Promise.reject({ response: { status: 404, data: { message: 'No existe.' } } });
  const api = { get: vi.fn((url, opts) => routes[`GET ${url}`]?.(opts) ?? miss()), post: vi.fn((url, body) => routes[`POST ${url}`]?.(body) ?? miss()) };
  return { api, setCsrf: vi.fn(), onUnauthorized: () => () => {}, errorMessage: (e) => e?.response?.data?.message ?? 'Error' };
});
const { api } = await import('../src/api.js');
const { ToastProvider } = await import('../src/toast.jsx');
const { default: MapPage } = await import('../src/pages/Map.jsx');

const serie = [{ t: 1, llamadas: 0, errores: 0 }, { t: 2, llamadas: 3, errores: 1 }];
const map = (activa = true) => ({
  generado: '2026-12-17T12:00:00Z',
  ventana: { id: '24h', desde: '2026-12-16T12:00:00Z', bucketMs: 3600000 },
  nucleo: { herramientas: { total: 9, activas: 8, propias: 3 }, trafico: { llamadas: 2, errores: 0, escrituras: 0, tasaError: 0, msMedio: null, ultima: null, serie, herramientas: [] }, pausa: { activa: false }, presupuesto: { pct: 12, nivel: 'ok', gastoEur: 1.2, topeEur: 10 } },
  nodos: [
    { id: 'lwc', nombre: 'Salesforce (LWC)', tipo: 'entrada', estado: 'ok', detalle: 'Entra con un ticket.', conmutable: false, activa: null },
    { id: 'myraypa', nombre: 'MyRAYPA', tipo: 'sistema', estado: activa ? 'ok' : 'desactivada', detalle: 'Responde.', ms: 40, conmutable: true, activa, catalogo: [{ nombre: 'myraypa_listar', riesgo: 'read', activa: true }, { nombre: 'myraypa_crear', riesgo: 'write', activa: false }], herramientas: { total: 4, activas: 4, escritura: 1 }, trafico: { llamadas: 3, errores: 1, escrituras: 0, tasaError: 1 / 3, msMedio: 100, ultima: '2026-12-17T11:00:00Z', serie, herramientas: [{ herramienta: 'myraypa_listar', llamadas: 3, errores: 1, escrituras: 0, usuarios: 2, ultima: '2026-12-17T11:00:00Z', ms: 100 }] } },
    { id: 'database', nombre: 'Base de datos', tipo: 'servicio', estado: 'ok', detalle: 'Responde.', conmutable: false, activa: null },
  ],
  enlaces: [
    { id: 'lwc', de: 'lwc', a: 'praxon', llamadas: 0, errores: 0, activo: true },
    { id: 'myraypa', de: 'praxon', a: 'myraypa', llamadas: 3, errores: 1, activo: activa },
    { id: 'database', de: 'praxon', a: 'database', llamadas: 0, errores: 0, activo: true },
  ],
  resumen: { llamadas: 3, errores: 1, escrituras: 0, conexiones: 2, conFallo: 0, desactivadas: activa ? 0 : 1 },
});
const mount = () => render(<MemoryRouter><ToastProvider><MapPage /></ToastProvider></MemoryRouter>);

beforeEach(() => {
  for (const k of Object.keys(routes)) delete routes[k];
  routes['GET /map'] = () => Promise.resolve({ data: map() });
  routes['GET /map/myraypa/events'] = () => Promise.resolve({ data: { eventos: [{ ts: '2026-12-17T11:00:00Z', tool: 'myraypa_listar', ok: false, user: 'ana' }] } });
  api.get.mockClear();
  api.post.mockClear();
});
afterEach(cleanup);

describe('map geometry', () => {
  it('places every node in its lane, routes the links with elbows and thickens them with traffic', () => {
    const g = layout(map().nodos);
    expect(Object.keys(g.rects).sort()).toEqual(['database', 'lwc', 'myraypa']);
    expect(g.rects.lwc.x + g.rects.lwc.w).toBeLessThan(g.core.x);
    expect(g.rects.myraypa.x).toBeGreaterThan(g.core.x + g.core.w);
    expect(g.rects.database.y).toBeGreaterThan(g.core.y + g.core.h);
    expect(g.height).toBeGreaterThan(g.rects.database.y + g.rects.database.h);
    expect(route('sistema', g.rects.myraypa, g.core).d).toMatch(/^M.* H.* V.* H/);
    expect(route('servicio', g.rects.database, g.core).d).toMatch(/^M.* V.* H.* V/);
    expect(strokeFor(0)).toBeLessThan(strokeFor(10));
    expect(strokeFor(1e12)).toBeLessThanOrEqual(7);
    expect(percent(0.333)).toBe('33 %');
  });
});

describe('map page', () => {
  it('shows the connections and, on selecting one, its traffic and recent activity', async () => {
    mount();
    const node = await screen.findByRole('button', { name: /MyRAYPA: Responde/ });
    expect(screen.getByRole('button', { name: /Base de datos/ })).toBeTruthy();
    await userEvent.click(node);
    expect((await screen.findAllByText('myraypa_listar', { selector: 'code' })).length).toBe(2); // in the tools list and in the recent activity
    expect(screen.getByText('· con error')).toBeTruthy();
    expect(screen.getByText('Apagada')).toBeTruthy(); // the tool list shows what is switched off
    expect(screen.getByText(/2 usuarios/)).toBeTruthy();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/map/myraypa/events', { params: { ventana: '24h' } }));
    expect(screen.getByRole('switch', { name: 'Desactivar MyRAYPA' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar detalle' }));
    expect(screen.queryByRole('complementary')).toBeNull(); // the detail is a drawer: it closes and the map stays
  });

  it('asks for confirmation before switching a connection off, and reloads', async () => {
    routes['POST /map/connection'] = () => Promise.resolve({ data: {} });
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /MyRAYPA/ }));
    await userEvent.click(await screen.findByRole('switch', { name: 'Desactivar MyRAYPA' }));
    expect(api.post).not.toHaveBeenCalled();
    routes['GET /map'] = () => Promise.resolve({ data: map(false) });
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Desactivar' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/map/connection', { id: 'myraypa', enabled: false }));
    expect(await screen.findByRole('button', { name: /MyRAYPA: Desactivada/ })).toBeTruthy();
  });

  it('nothing is open until a node is chosen, and a down connection says so on its card', async () => {
    routes['GET /map'] = () => Promise.resolve({ data: { ...map(false), nodos: map(false).nodos.map((n) => (n.id === 'database' ? { ...n, estado: 'error' } : n)) } });
    mount();
    await screen.findByRole('button', { name: /Base de datos: Con fallo/ });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getAllByText('SIN CONEXIÓN').length).toBe(1);
    expect(screen.getByText('DESACTIVADA')).toBeTruthy();
  });

  it('a service managed by configuration has no switch', async () => {
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /Base de datos/ }));
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText(/se gestiona por configuración/)).toBeTruthy();
  });

  it('changes the period and asks again', async () => {
    mount();
    await screen.findByRole('button', { name: /MyRAYPA/ });
    await userEvent.click(screen.getByRole('button', { name: '7 días' }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/map', { params: { ventana: '7d' } }));
  });
});
