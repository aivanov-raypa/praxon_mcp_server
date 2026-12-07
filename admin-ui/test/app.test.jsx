import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const routes = {};
vi.mock('../src/api.js', () => {
  const api = { get: vi.fn((url) => routes[`GET ${url}`]?.() ?? Promise.reject({ response: { status: 404, data: { message: 'No existe.' } } })), post: vi.fn((url, body) => routes[`POST ${url}`]?.(body) ?? Promise.resolve({ data: {} })) };
  return { api, setCsrf: vi.fn(), onUnauthorized: () => () => {}, errorMessage: (e) => e?.response?.data?.message ?? 'No se puede contactar con el servidor.', statusOf: (e) => e?.response?.status ?? 0 };
});
const { api } = await import('../src/api.js');
const { AuthProvider } = await import('../src/auth.jsx');
const { ToastProvider } = await import('../src/toast.jsx');
const { default: App } = await import('../src/App.jsx');

const ok = (data) => () => Promise.resolve({ data });
const session = { email: 'ana@raypa.com', csrf: 'c', expiresAt: Date.now() + 1000 };
const mount = (path = '/') => render(<MemoryRouter initialEntries={[path]}><ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider></MemoryRouter>);
const inDialog = (name) => [...screen.getByRole('dialog').querySelectorAll('button')].find((b) => b.textContent.trim() === name);

beforeEach(() => {
  for (const k of Object.keys(routes)) delete routes[k];
  api.get.mockClear();
  api.post.mockClear();
});
afterEach(cleanup);

describe('login', () => {
  it('shows the login page without a session and signs in with password and code', async () => {
    routes['GET /me'] = () => Promise.reject({ response: { status: 401 } });
    routes['GET /mode'] = ok({ secondFactor: 'totp' });
    routes['POST /login'] = ok(session);
    routes['GET /status'] = ok({ pause: null, budget: null, tools: { total: 3, disabled: 1 }, uptimeSeconds: 120 });
    mount();
    await userEvent.type(await screen.findByLabelText('Correo'), 'ana@raypa.com');
    await userEvent.type(screen.getByLabelText('Contraseña'), 'x'.repeat(14));
    await userEvent.type(screen.getByLabelText(/Código de la app/), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/login', { email: 'ana@raypa.com', password: 'x'.repeat(14), code: '123456' }));
    expect(await screen.findByRole('heading', { name: 'Estado' })).toBeTruthy();
  });
  it('shows the server message when the login fails', async () => {
    routes['GET /me'] = () => Promise.reject({ response: { status: 401 } });
    routes['GET /mode'] = ok({ secondFactor: 'totp' });
    routes['POST /login'] = () => Promise.reject({ response: { status: 401, data: { message: 'Credenciales incorrectas.' } } });
    mount();
    await userEvent.type(await screen.findByLabelText('Correo'), 'a@b.co');
    await userEvent.type(screen.getByLabelText('Contraseña'), 'x');
    await userEvent.type(screen.getByLabelText(/Código/), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Credenciales incorrectas.');
  });
  it('asks for the emailed code in a second step', async () => {
    routes['GET /me'] = () => Promise.reject({ response: { status: 401 } });
    routes['GET /mode'] = ok({ secondFactor: 'email' });
    routes['POST /login'] = ok({ challenge: 'abc' });
    mount();
    await userEvent.type(await screen.findByLabelText('Correo'), 'a@b.co');
    await userEvent.type(screen.getByLabelText('Contraseña'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar código' }));
    expect(await screen.findByLabelText('Código recibido por correo')).toBeTruthy();
  });
});

describe('with a session', () => {
  beforeEach(() => {
    routes['GET /me'] = ok(session);
    routes['GET /status'] = ok({ pause: null, budget: { gastoEur: 13.4, topeEur: 20, pct: 67, nivel: 'normal', llamadas: { minuto: 3, hora: 142 } }, tools: { total: 3, disabled: 1 }, uptimeSeconds: 7200 });
  });
  it('shows the state, and pausing asks for confirmation first', async () => {
    routes['POST /pause'] = ok({});
    mount();
    expect((await screen.findAllByText('13,40 €')).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: 'Pausar Praxon' }));
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(inDialog('Pausar'));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/pause', { on: true }));
  });
  it('lists tools and asks before switching a write tool back on', async () => {
    routes['GET /tools'] = ok({ tools: [{ name: 'salesforce_get_case', connector: 'salesforce', risk: 'read', description: 'Lee un caso', enabled: true }, { name: 'salesforce_update_case', connector: 'salesforce', risk: 'write', description: 'Cambia un caso', enabled: false }] });
    routes['POST /tools/toggle'] = ok({});
    mount('/herramientas');
    await userEvent.click(await screen.findByRole('button', { name: /salesforce/ }));
    await userEvent.click(await screen.findByRole('switch', { name: 'salesforce_update_case' }));
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(inDialog('Activar'));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/tools/toggle', { name: 'salesforce_update_case', enabled: true }));
  });
  describe('tools page', () => {
    const list = [
      { name: 'salesforce_get_case', connector: 'salesforce', risk: 'read', description: 'Lee un caso', enabled: true },
      { name: 'salesforce_update_case', connector: 'salesforce', risk: 'write', description: 'Cambia un caso', enabled: false },
      { name: 'google_read_mail', connector: 'google', risk: 'read', description: 'Lee el correo electrónico', enabled: true },
    ];
    beforeEach(() => {
      routes['GET /tools'] = ok({ tools: list });
    });
    it('starts with every connector folded and unfolds one on demand', async () => {
      mount('/herramientas');
      const group = await screen.findByRole('button', { name: /google/ });
      expect(group.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByRole('switch')).toBeNull();
      await userEvent.click(group);
      expect(group.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByRole('switch', { name: 'google_read_mail' })).toBeTruthy();
    });
    it('expands and collapses everything with the two buttons', async () => {
      mount('/herramientas');
      await userEvent.click(await screen.findByRole('button', { name: 'Expandir todo' }));
      expect(screen.getAllByRole('switch')).toHaveLength(3);
      await userEvent.click(screen.getByRole('button', { name: 'Colapsar todo' }));
      expect(screen.queryByRole('switch')).toBeNull();
    });
    it('searches ignoring accents and opens the connectors that match', async () => {
      mount('/herramientas');
      await userEvent.type(await screen.findByLabelText('Buscar'), 'electronico');
      expect(screen.getByRole('switch', { name: 'google_read_mail' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /salesforce/ })).toBeNull();
      expect(screen.getByRole('status').textContent).toContain('1 de 3 herramientas');
    });
    it('filters by risk and by state, and clears the filters when nothing matches', async () => {
      mount('/herramientas');
      await userEvent.selectOptions(await screen.findByLabelText('Riesgo'), 'write');
      expect(screen.getAllByRole('switch')).toHaveLength(1);
      await userEvent.selectOptions(screen.getByLabelText('Estado'), 'on');
      expect(await screen.findByText('Ninguna herramienta coincide')).toBeTruthy();
      await userEvent.click(screen.getByRole('button', { name: 'Quitar filtros' }));
      await userEvent.click(screen.getByRole('button', { name: 'Expandir todo' }));
      expect(screen.getAllByRole('switch')).toHaveLength(3);
    });
  });
  it('shows the paused state with who paused it and offers to resume', async () => {
    routes['GET /status'] = ok({ pause: { desde: null, por: 'admin:ana@raypa.com', motivo: 'desde la consola' }, budget: { gastoEur: 19, topeEur: 20, pct: 95, nivel: 'recorte', llamadas: { minuto: 0, hora: 0 } }, tools: { total: 3, disabled: 0 }, uptimeSeconds: 60 });
    mount();
    expect((await screen.findAllByText('En pausa')).length).toBeGreaterThan(0);
    expect(screen.getByText(/admin:ana@raypa.com/)).toBeTruthy();
    expect(screen.getByText('Uso reducido')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reanudar Praxon' })).toBeTruthy();
  });
  it('keeps the document list honest after a refused change (409)', async () => {
    let calls = 0;
    routes['GET /knowledge'] = () => Promise.resolve({ data: { docTypes: ['manual'], documents: [{ id: '1', title: 'Manual X', docType: 'manual', language: 'es', status: ++calls > 1 ? 'approved' : 'draft', scope: { series: 'S' } }] } });
    routes['POST /knowledge/approve'] = () => Promise.reject({ response: { status: 409, data: { message: 'El documento no está en un estado que permita ese cambio.' } } });
    mount('/conocimiento');
    await userEvent.click(await screen.findByRole('button', { name: 'Aprobar' }));
    await userEvent.click(inDialog('Aprobar'));
    expect(await screen.findByRole('button', { name: 'Retirar' })).toBeTruthy();
  });
  it('tells the administrator the knowledge base is off when the server says 404', async () => {
    mount('/conocimiento');
    expect(await screen.findByText('La base de conocimiento no está activada')).toBeTruthy();
  });
  it('lists documents with their state and the actions that fit it', async () => {
    routes['GET /knowledge'] = ok({ docTypes: ['manual'], documents: [{ id: '1', title: 'Manual SW9000', docType: 'manual', version: '2', language: 'es', status: 'draft', scope: { series: 'SW9000' } }] });
    mount('/conocimiento');
    expect(await screen.findByText('Manual SW9000')).toBeTruthy();
    expect(screen.getByText('Borrador')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Aprobar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retirar' })).toBeNull();
  });
  it('loads the audit with the filters as query parameters', async () => {
    routes['GET /audit'] = ok({ events: [{ ts: '2026-12-06T10:00:00Z', event: 'tool_call', tool: 'x' }] });
    mount('/auditoria');
    expect(await screen.findByText('tool_call')).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/audit', { params: { limit: '50' } });
  });
});
