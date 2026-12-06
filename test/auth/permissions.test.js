import { describe, it, expect } from 'vitest';
import { GROUPS, BASE_ONLY, groupOf, canUse, cleanGroups, hasGroup, groupsForRoles } from '../../src/tools/groups.js';
import { DeviceAuth } from '../../src/auth/devices.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { createMyraypaConnector } from '../../src/connectors/myraypa/index.js';
import { FakeMyraypa } from '../../src/connectors/myraypa/fake.js';
import { FakeGithub } from '../../src/integrations/github.js';
import { Orchestrator } from '../../src/engine/orchestrator.js';
import { MemoryAudit } from '../../src/audit/log.js';
import { Session } from '../../src/engine/session.js';
import { config, stubModel, use } from '../support/helpers.js';

const tool = (connector, name) => ({ connector, name: `${connector}_${name}` });

describe('group of each tool', () => {
  it('ticket, roadmap and report tools belong to tickets; agent tools belong to agents', () => {
    expect(groupOf(tool('myraypa', 'listar_tickets'))).toBe('tickets');
    expect(groupOf(tool('myraypa', 'detalle_roadmap'))).toBe('tickets');
    expect(groupOf(tool('myraypa', 'informe_horas'))).toBe('tickets');
    for (const n of ['lanzar_agente', 'estado_agente', 'cancelar_agente']) expect(groupOf(tool('myraypa', n))).toBe('agentes');
  });
  it('code, commits and PRs belong to agents; calendar and mail belong to google', () => {
    expect(groupOf(tool('github', 'leer_codigo'))).toBe('agentes');
    expect(groupOf(tool('praxon', 'parche_pr'))).toBe('agentes');
    expect(groupOf(tool('google', 'correo_leer'))).toBe('google');
    expect(groupOf(tool('google', 'agenda_eventos'))).toBe('google');
  });
  it('things specific to each person (time, reminders, undo, screen) are base', () => {
    for (const n of ['hora_actual', 'crear_recordatorio', 'listar_recordatorios', 'deshacer_ultimo_cambio', 'mostrar_en_pantalla']) expect(groupOf(tool('praxon', n))).toBe('base');
  });
  it('permanent notes and automatic review are global: only for whoever administers Praxon (agents)', () => {
    for (const n of ['recordar_nota', 'olvidar_nota', 'notas_guardadas', 'propuestas_pendientes', 'aplicar_propuesta', 'revisar_tickets']) expect(groupOf(tool('praxon', n))).toBe('agentes');
    expect(canUse(['base', 'tickets'], tool('praxon', 'recordar_nota'))).toBe(false);
  });
  it('an unknown tool falls into the most restricted group, it is never left open', () => {
    expect(groupOf(tool('praxon', 'cosa_nueva'))).toBe('agentes');
    expect(groupOf(tool('salesforce', 'listar_casos'))).toBe('sf-supervisor'); // no declared risk: the highest level
  });
  it('Salesforce: each role includes the previous ones and with no role there is nothing', () => {
    const read = { connector: 'salesforce', name: 'salesforce_get_case_context', risk: 'read' };
    const write = { connector: 'salesforce', name: 'salesforce_update_case', risk: 'write' };
    expect(groupsForRoles(['Praxon_Read'])).toEqual(['base', 'sf-read']);
    expect(groupsForRoles(['Praxon_Write'])).toEqual(['base', 'sf-read', 'sf-write']);
    expect(groupsForRoles(['Praxon_Supervisor'])).toEqual(['base', 'sf-read', 'sf-write', 'sf-supervisor']);
    expect(groupsForRoles([])).toEqual([]);
    expect(groupsForRoles(['Bypass_Case_Process', 'admin'])).toEqual([]);
    expect(canUse(groupsForRoles(['Praxon_Read']), read)).toBe(true);
    expect(canUse(groupsForRoles(['Praxon_Read']), write)).toBe(false); // Read never writes
    expect(canUse(groupsForRoles(['Praxon_Write']), write)).toBe(true);
    // No Salesforce role opens the MyRAYPA tools or the administration ones.
    for (const roles of [['Praxon_Read'], ['Praxon_Write'], ['Praxon_Supervisor']]) {
      expect(canUse(groupsForRoles(roles), tool('myraypa', 'actualizar_ticket'))).toBe(false);
      expect(canUse(groupsForRoles(roles), tool('praxon', 'recordar_nota'))).toBe(false);
    }
    // MyRAYPA cannot grant Salesforce groups.
    expect(cleanGroups(['base', 'sf-write', 'sf-supervisor'])).toEqual(['base']);
  });
  it('all tools registered today have a valid group', () => {
    const reg = new ToolRegistry().registerConnector(createMyraypaConnector({ client: new FakeMyraypa(), github: new FakeGithub() }));
    for (const t of reg.list()) expect(GROUPS).toContain(groupOf(t));
  });
});

describe('canUse and cleanGroups', () => {
  it('with no groups only base tools are usable', () => {
    expect(canUse(null, tool('praxon', 'hora_actual'))).toBe(true);
    expect(canUse(null, tool('myraypa', 'listar_tickets'))).toBe(false);
    expect(canUse([], tool('myraypa', 'listar_tickets'))).toBe(false);
  });
  it('with tickets but no agents an agent cannot be launched', () => {
    expect(canUse(['base', 'tickets'], tool('myraypa', 'crear_ticket'))).toBe(true);
    expect(canUse(['base', 'tickets'], tool('myraypa', 'lanzar_agente'))).toBe(false);
    expect(canUse(['base', 'tickets', 'agentes'], tool('myraypa', 'lanzar_agente'))).toBe(true);
  });
  it('if MyRAYPA sends no groups the minimum is applied, and unknown ones are ignored', () => {
    expect(cleanGroups(undefined)).toEqual(BASE_ONLY);
    expect(cleanGroups(['agentes', 'admin', 'agentes'])).toEqual(['agentes']);
  });
  it('hasGroup', () => {
    expect(hasGroup({ groups: ['agentes'] }, 'agentes')).toBe(true);
    expect(hasGroup({}, 'agentes')).toBe(false);
    expect(hasGroup(null, 'agentes')).toBe(false);
  });
});

describe('identity on authentication', () => {
  const mk = (verify, legacy = true) => new DeviceAuth({ config: { ALLOW_LEGACY_TOKEN: legacy, PRAXON_TOKEN: 'token-largo-123456', PRAXON_USER: 'dev' }, myraypa: { verifyDevice: verify } });
  it('a device receives the groups returned by MyRAYPA', async () => {
    const id = await mk(async () => ({ ok: true, deviceId: 'd1', email: 'a@raypa.com', username: 'a', groups: ['base', 'tickets'] })).authenticate('Bearer pxd_abc');
    expect(id.groups).toEqual(['base', 'tickets']);
  });
  it('old MyRAYPA without groups: minimum, not everything', async () => {
    const id = await mk(async () => ({ ok: true, deviceId: 'd1', email: 'a@raypa.com', username: 'a' })).authenticate('Bearer pxd_abc');
    expect(id.groups).toEqual(BASE_ONLY);
  });
  it('the shared development token keeps all groups', async () => {
    const id = await mk(async () => ({ ok: false })).authenticate('Bearer token-largo-123456');
    expect(id.groups).toEqual(GROUPS);
  });
});

describe('orchestrator with groups', () => {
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

  it('the model does not receive agent tools if the person does not have that group', async () => {
    const s = setup(['base', 'tickets'], [[{ type: 'text', text: 'ok' }]]);
    await s.orchestrator.handleUserText(s.session, { text: 'hola' }, s.emit);
    const names = s.model.calls[0].tools.map((t) => t.name);
    expect(names).toContain('myraypa_listar_tickets');
    expect(names).not.toContain('myraypa_lanzar_agente');
    expect(names).not.toContain('myraypa_cancelar_agente');
  });

  it('with the agents group they are offered', async () => {
    const s = setup(['base', 'tickets', 'agentes'], [[{ type: 'text', text: 'ok' }]]);
    await s.orchestrator.handleUserText(s.session, { text: 'hola' }, s.emit);
    expect(s.model.calls[0].tools.map((t) => t.name)).toContain('myraypa_lanzar_agente');
  });

  it('if the model requests a tool without permission, it is not executed and a notice is given', async () => {
    const s = setup(['base', 'tickets'], [
      [use('myraypa_cancelar_agente', { runId: 'r1' })],
      [{ type: 'text', text: 'no puedo' }],
    ]);
    await s.orchestrator.handleUserText(s.session, { text: 'cancela el agente' }, s.emit);
    expect(s.out.find((m) => m.type === 'confirm_request')).toBeUndefined();
    const result = JSON.stringify(s.model.calls[1].messages.at(-1));
    expect(result).toContain('no tiene acceso');
  });

  it('session without groups: not even tickets', async () => {
    const s = setup(null, [[{ type: 'text', text: 'ok' }]]);
    await s.orchestrator.handleUserText(s.session, { text: 'hola' }, s.emit);
    expect(s.model.calls[0].tools.map((t) => t.name)).not.toContain('myraypa_listar_tickets');
  });
});
