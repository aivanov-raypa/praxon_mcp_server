import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { MemoryAudit } from '../src/audit/log.js';
import { loadConfig } from '../src/config.js';
import { FakeMyraypa } from '../src/connectors/myraypa/fake.js';
import { currentUserEmail } from '../src/identity.js';
import { DeviceAuth, RateLimiter } from '../src/auth.js';

const SECRET = 's'.repeat(40);
let app;
afterEach(async () => app?.server.close());

class SpyMyraypa extends FakeMyraypa {
  actedAs = [];
  listProjects() {
    this.actedAs.push(currentUserEmail());
    return super.listProjects();
  }
}

async function start(env = {}, { authLimiter } = {}) {
  const myraypa = new SpyMyraypa();
  myraypa.webUsers.set('ana@raypa.com', { username: 'Ana', groups: ['base', 'tickets'] });
  myraypa.webUsers.set('luis@raypa.com', { username: 'Luis', groups: ['base', 'tickets'], webEnabled: false });
  const config = loadConfig({ PRAXON_TOKEN: 'token-de-pruebas-1234', PORT: '0', HOST: '127.0.0.1', PRAXON_USER: 'alex', GATEWAY_TOKEN: SECRET, ...env });
  const audit = new MemoryAudit();
  const auth = new DeviceAuth({ config, myraypa });
  app = createApp(config, { audit, myraypa, auth, authLimiter });
  return { port: await app.server.listen(), myraypa, audit };
}

const open = (port, { token = SECRET, user } = {}) =>
  new Promise((resolve, reject) => {
    const headers = { Authorization: `Bearer ${token}`, ...(user !== undefined ? { 'X-Praxon-User': user } : {}) };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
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
  throw new Error(`no llego el mensaje: ${JSON.stringify(ws.messages)}`);
};

describe('autenticación de la pasarela', () => {
  const mk = (verifyUser, gatewayToken = SECRET) => new DeviceAuth({ config: { GATEWAY_TOKEN: gatewayToken, ALLOW_LEGACY_TOKEN: false, PRAXON_TOKEN: 'x'.repeat(20) }, myraypa: { verifyUser } });
  const ok = async (email) => ({ ok: true, email, username: 'Ana', groups: ['base', 'tickets', 'okr-consulta'], webEnabled: true });

  it('con el secreto y una persona habilitada devuelve su identidad con sus grupos', async () => {
    const id = await mk(ok).authenticate(`Bearer ${SECRET}`, { gatewayUser: ' Ana@Raypa.com ' });
    expect(id).toMatchObject({ kind: 'gateway', email: 'ana@raypa.com', key: 'web:ana@raypa.com', deviceId: null, groups: ['base', 'tickets', 'okr-consulta'] });
  });

  it('el secreto sin correo, o un correo sin secreto, no autentica', async () => {
    const a = mk(ok);
    expect(await a.authenticate(`Bearer ${SECRET}`)).toBeNull();
    expect(await a.authenticate('Bearer otro-secreto-cualquiera-0000000000000000', { gatewayUser: 'ana@raypa.com' })).toBeNull();
    expect(await a.authenticate(undefined, { gatewayUser: 'ana@raypa.com' })).toBeNull();
  });

  it('sin GATEWAY_TOKEN configurado la pasarela está desactivada', async () => {
    expect(await mk(ok, null).authenticate(`Bearer ${SECRET}`, { gatewayUser: 'ana@raypa.com' })).toBeNull();
  });

  it('una persona sin acceso web o desconocida recibe denied, no null', async () => {
    const a = mk(async () => ({ ok: true, email: 'x@y.com', webEnabled: false, groups: ['base'] }));
    expect(await a.authenticate(`Bearer ${SECRET}`, { gatewayUser: 'x@y.com' })).toEqual({ denied: true });
    const b = mk(async () => ({ ok: false }));
    expect(await b.authenticate(`Bearer ${SECRET}`, { gatewayUser: 'x@y.com' })).toEqual({ denied: true });
    expect(await b.authenticate(`Bearer ${SECRET}`, { gatewayUser: 'sin-arroba' })).toEqual({ denied: true });
  });

  it('el correo se normaliza, se cachea 60 s y fresh lo ignora', async () => {
    const verify = vi.fn(ok);
    const a = mk(verify);
    await a.authenticate(`Bearer ${SECRET}`, { gatewayUser: 'ANA@raypa.com' });
    await a.authenticate(`Bearer ${SECRET}`, { gatewayUser: 'ana@raypa.com' });
    expect(verify).toHaveBeenCalledTimes(1);
    await a.verifyUser('ana@raypa.com', { fresh: true });
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('GATEWAY_TOKEN se valida al cargar la configuración', () => {
    expect(() => loadConfig({ PRAXON_TOKEN: 'token-de-pruebas-1234', GATEWAY_TOKEN: 'corto' })).toThrow();
    expect(loadConfig({ PRAXON_TOKEN: 'token-de-pruebas-1234', GATEWAY_TOKEN: '' }).GATEWAY_TOKEN).toBeUndefined();
  });
});

describe('conexión web por la pasarela', () => {
  it('una persona habilitada conversa y las consultas van a su nombre', async () => {
    const { port, myraypa } = await start();
    const ws = await open(port, { user: 'ana@raypa.com' });
    ws.send(JSON.stringify({ type: 'user_text', sessionId: 'sesion-web-0001', text: '¿Qué proyectos tengo?' }));
    await waitFor(ws, (m) => m.type === 'assistant_done');
    expect(new Set(myraypa.actedAs)).toEqual(new Set(['ana@raypa.com']));
    ws.close();
  });

  it('sin acceso web: 403; con un secreto incorrecto: 401', async () => {
    const { port } = await start();
    await expect(open(port, { user: 'luis@raypa.com' })).rejects.toMatchObject({ status: 403 });
    await expect(open(port, { user: 'nadie@raypa.com' })).rejects.toMatchObject({ status: 403 });
    await expect(open(port, { token: 'incorrecto-incorrecto-incorrecto-123456', user: 'ana@raypa.com' })).rejects.toMatchObject({ status: 401 });
  });

  it('los rechazos por falta de acceso no bloquean la IP de la pasarela; los de credencial sí', async () => {
    const { port } = await start({}, { authLimiter: new RateLimiter({ max: 2, windowMs: 60_000 }) });
    for (let i = 0; i < 5; i++) await expect(open(port, { user: 'luis@raypa.com' })).rejects.toMatchObject({ status: 403 });
    (await open(port, { user: 'ana@raypa.com' })).close();
    for (let i = 0; i < 2; i++) await expect(open(port, { token: 'mal-mal-mal-mal-mal-mal-mal-mal-12345', user: 'ana@raypa.com' })).rejects.toMatchObject({ status: 401 });
    await expect(open(port, { user: 'ana@raypa.com' })).rejects.toMatchObject({ status: 429 });
  });

  it('desde la web solo se aceptan user_text, confirm y cancel', async () => {
    const { port } = await start();
    const ws = await open(port, { user: 'ana@raypa.com' });
    for (const msg of [
      { type: 'panel_get', panel: 'tools' },
      { type: 'panel_get', panel: 'memoria' },
      { type: 'panel_action', panel: 'tools', accion: 'toggle', id: 'myraypa_crear_ticket' },
      { type: 'panel_action', panel: 'status', accion: 'pausa', id: 'x' },
      { type: 'agents_list' },
      { type: 'agent_merge', runId: 'r1', sha: 'a'.repeat(40), numero: 3 },
      { type: 'proposals_run' },
      { type: 'proposal_decision', briefingId: 'b', actionId: 'a', accepted: true },
      { type: 'usage_get' },
      { type: 'stt_start' },
      { type: 'speak', id: 'x', text: 'hola' },
    ]) {
      ws.messages.length = 0;
      ws.send(JSON.stringify(msg));
      expect((await waitFor(ws, (m) => m.type === 'error')).message).toContain('no está disponible desde la web');
    }
    ws.close();
  });

  it('los avisos generales no llegan a las conexiones web', async () => {
    const { port } = await start();
    const web = await open(port, { user: 'ana@raypa.com' });
    const dev = await open(port, { token: 'token-de-pruebas-1234' }).catch(() => null); // sin ALLOW_LEGACY_TOKEN: no se abre
    expect(dev).toBeNull();
    app.server.broadcast({ type: 'agents_changed' });
    await new Promise((r) => setTimeout(r, 50));
    expect(web.messages.some((m) => m.type === 'agents_changed')).toBe(false);
    web.close();
  });

  it('una persona a la que se le quita el acceso pierde la conexión en la siguiente revalidación', async () => {
    const { port, myraypa } = await start();
    const ws = await open(port, { user: 'ana@raypa.com' });
    const closed = new Promise((r) => ws.on('close', (code) => r(code)));
    myraypa.webUsers.delete('ana@raypa.com');
    await app.server.reverify();
    expect(await closed).toBe(4401);
  });

  it('los cambios de grupos se aplican a la conexión abierta sin reconectar', async () => {
    const { port, myraypa } = await start();
    const ws = await open(port, { user: 'ana@raypa.com' });
    myraypa.webUsers.set('ana@raypa.com', { username: 'Ana', groups: ['base', 'tickets', 'okr-consulta'] });
    await app.server.reverify();
    const live = [...app.server.wss.clients].find((c) => c.identity?.email === 'ana@raypa.com');
    expect(live.identity.groups).toEqual(['base', 'tickets', 'okr-consulta']);
    ws.close();
  });
});
