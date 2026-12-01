import { describe, it, expect } from 'vitest';
import { GROUPS, BASE_ONLY, groupOf, canUse, cleanGroups, hasGroup } from '../src/tools/groups.js';
import { DeviceAuth } from '../src/auth.js';
import { ToolRegistry } from '../src/tools/registry.js';
import { createMyraypaConnector } from '../src/connectors/myraypa/index.js';
import { FakeMyraypa } from '../src/connectors/myraypa/fake.js';
import { FakeGithub } from '../src/integrations/github.js';
import { Orchestrator } from '../src/orchestrator.js';
import { MemoryAudit } from '../src/audit/log.js';
import { Session } from '../src/session.js';
import { config, stubModel, use } from './helpers.js';

const tool = (connector, name) => ({ connector, name: `${connector}_${name}` });

describe('grupo de cada herramienta', () => {
  it('las de tickets, roadmaps e informes son de tickets; las de agentes, de agentes', () => {
    expect(groupOf(tool('myraypa', 'listar_tickets'))).toBe('tickets');
    expect(groupOf(tool('myraypa', 'detalle_roadmap'))).toBe('tickets');
    expect(groupOf(tool('myraypa', 'informe_horas'))).toBe('tickets');
    for (const n of ['lanzar_agente', 'estado_agente', 'cancelar_agente']) expect(groupOf(tool('myraypa', n))).toBe('agentes');
  });
  it('código, commits y PR son de agentes; agenda y correo, de google', () => {
    expect(groupOf(tool('github', 'leer_codigo'))).toBe('agentes');
    expect(groupOf(tool('praxon', 'parche_pr'))).toBe('agentes');
    expect(groupOf(tool('google', 'correo_leer'))).toBe('google');
    expect(groupOf(tool('google', 'agenda_eventos'))).toBe('google');
  });
  it('lo propio de cada persona (hora, recordatorios, deshacer, pantalla) es base', () => {
    for (const n of ['hora_actual', 'crear_recordatorio', 'listar_recordatorios', 'deshacer_ultimo_cambio', 'mostrar_en_pantalla']) expect(groupOf(tool('praxon', n))).toBe('base');
  });
  it('las notas permanentes y la revisión automática son globales: solo para quien administra Praxon (agentes)', () => {
    for (const n of ['recordar_nota', 'olvidar_nota', 'notas_guardadas', 'propuestas_pendientes', 'aplicar_propuesta', 'revisar_tickets']) expect(groupOf(tool('praxon', n))).toBe('agentes');
    expect(canUse(['base', 'tickets'], tool('praxon', 'recordar_nota'))).toBe(false);
  });
  it('una herramienta desconocida cae en el grupo más restringido, nunca queda abierta', () => {
    expect(groupOf(tool('praxon', 'cosa_nueva'))).toBe('agentes');
    expect(groupOf(tool('salesforce', 'listar_casos'))).toBe('agentes');
  });
  it('todas las herramientas registradas hoy tienen un grupo válido', () => {
    const reg = new ToolRegistry().registerConnector(createMyraypaConnector({ client: new FakeMyraypa(), github: new FakeGithub() }));
    for (const t of reg.list()) expect(GROUPS).toContain(groupOf(t));
  });
});

describe('canUse y cleanGroups', () => {
  it('sin grupos solo se usan las de base', () => {
    expect(canUse(null, tool('praxon', 'hora_actual'))).toBe(true);
    expect(canUse(null, tool('myraypa', 'listar_tickets'))).toBe(false);
    expect(canUse([], tool('myraypa', 'listar_tickets'))).toBe(false);
  });
  it('con tickets pero sin agentes no se lanza un agente', () => {
    expect(canUse(['base', 'tickets'], tool('myraypa', 'crear_ticket'))).toBe(true);
    expect(canUse(['base', 'tickets'], tool('myraypa', 'lanzar_agente'))).toBe(false);
    expect(canUse(['base', 'tickets', 'agentes'], tool('myraypa', 'lanzar_agente'))).toBe(true);
  });
  it('si MyRAYPA no envía grupos se aplica el mínimo, y se ignoran los desconocidos', () => {
    expect(cleanGroups(undefined)).toEqual(BASE_ONLY);
    expect(cleanGroups(['agentes', 'admin', 'agentes'])).toEqual(['agentes']);
  });
  it('hasGroup', () => {
    expect(hasGroup({ groups: ['agentes'] }, 'agentes')).toBe(true);
    expect(hasGroup({}, 'agentes')).toBe(false);
    expect(hasGroup(null, 'agentes')).toBe(false);
  });
});

describe('identidad al autenticar', () => {
  const mk = (verify, legacy = true) => new DeviceAuth({ config: { ALLOW_LEGACY_TOKEN: legacy, PRAXON_TOKEN: 'token-largo-123456', PRAXON_USER: 'dev' }, myraypa: { verifyDevice: verify } });
  it('un dispositivo recibe los grupos que devuelve MyRAYPA', async () => {
    const id = await mk(async () => ({ ok: true, deviceId: 'd1', email: 'a@raypa.com', username: 'a', groups: ['base', 'tickets'] })).authenticate('Bearer pxd_abc');
    expect(id.groups).toEqual(['base', 'tickets']);
  });
  it('MyRAYPA antiguo sin groups: mínimo, no todo', async () => {
    const id = await mk(async () => ({ ok: true, deviceId: 'd1', email: 'a@raypa.com', username: 'a' })).authenticate('Bearer pxd_abc');
    expect(id.groups).toEqual(BASE_ONLY);
  });
  it('el token compartido de desarrollo conserva todos los grupos', async () => {
    const id = await mk(async () => ({ ok: false })).authenticate('Bearer token-largo-123456');
    expect(id.groups).toEqual(GROUPS);
  });
});

describe('orquestador con grupos', () => {
  const setup = (groups, messages) => {
    const myraypa = new FakeMyraypa();
    const github = new FakeGithub();
    const audit = new MemoryAudit();
    const model = stubModel(...messages);
    const registry = new ToolRegistry().registerConnector(createMyraypaConnector({ client: myraypa, github }));
    const orchestrator = new Orchestrator({ model, registry, audit, config, systemPrompt: 'test' });
    const session = new Session('s1', 'alex');
    session.groups = groups;
    const out = [];
    return { model, myraypa, audit, orchestrator, session, out, emit: (m) => out.push(m) };
  };

  it('el modelo no recibe las herramientas de agentes si la persona no tiene ese grupo', async () => {
    const s = setup(['base', 'tickets'], [[{ type: 'text', text: 'ok' }]]);
    await s.orchestrator.handleUserText(s.session, { text: 'hola' }, s.emit);
    const names = s.model.calls[0].tools.map((t) => t.name);
    expect(names).toContain('myraypa_listar_tickets');
    expect(names).not.toContain('myraypa_lanzar_agente');
    expect(names).not.toContain('myraypa_cancelar_agente');
  });

  it('con el grupo agentes sí se ofrecen', async () => {
    const s = setup(['base', 'tickets', 'agentes'], [[{ type: 'text', text: 'ok' }]]);
    await s.orchestrator.handleUserText(s.session, { text: 'hola' }, s.emit);
    expect(s.model.calls[0].tools.map((t) => t.name)).toContain('myraypa_lanzar_agente');
  });

  it('si el modelo pide una herramienta sin permiso, no se ejecuta y se informa', async () => {
    const s = setup(['base', 'tickets'], [
      [use('myraypa_cancelar_agente', { runId: 'r1' })],
      [{ type: 'text', text: 'no puedo' }],
    ]);
    await s.orchestrator.handleUserText(s.session, { text: 'cancela el agente' }, s.emit);
    expect(s.out.find((m) => m.type === 'confirm_request')).toBeUndefined();
    const result = JSON.stringify(s.model.calls[1].messages.at(-1));
    expect(result).toContain('no tiene acceso');
  });

  it('sesión sin grupos: ni siquiera los tickets', async () => {
    const s = setup(null, [[{ type: 'text', text: 'ok' }]]);
    await s.orchestrator.handleUserText(s.session, { text: 'hola' }, s.emit);
    expect(s.model.calls[0].tools.map((t) => t.name)).not.toContain('myraypa_listar_tickets');
  });
});
