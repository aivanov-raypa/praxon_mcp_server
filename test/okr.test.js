import { describe, it, expect, vi } from 'vitest';
import { ToolRegistry } from '../src/tools/registry.js';
import { createOkrConnector } from '../src/connectors/okr/index.js';
import { createMyraypaConnector } from '../src/connectors/myraypa/index.js';
import { FakeMyraypa } from '../src/connectors/myraypa/fake.js';
import { HttpMyraypaClient } from '../src/connectors/myraypa/client.js';
import { FakeGithub } from '../src/integrations/github.js';
import { Orchestrator } from '../src/orchestrator.js';
import { MemoryAudit } from '../src/audit/log.js';
import { Session } from '../src/session.js';
import { buildSystemPrompt } from '../src/prompts.js';
import { runAsUser } from '../src/identity.js';
import { groupOf, canUse, GROUPS } from '../src/tools/groups.js';
import { config, stubModel, use } from './helpers.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const build = () => {
  const client = new FakeMyraypa();
  const registry = new ToolRegistry().registerConnector(createMyraypaConnector({ client, github: new FakeGithub() })).registerConnector(createOkrConnector({ client }));
  return { client, registry };
};

describe('conector okr', () => {
  it('registra seis herramientas: cuatro de lectura (okr-consulta) y dos de escritura (okr-escritura)', () => {
    const { registry } = build();
    const okr = registry.list().filter((t) => t.connector === 'okr');
    expect(okr.map((t) => t.name).sort()).toEqual(['okr_detalle_objetivo', 'okr_estado_planificacion', 'okr_marcar_hito', 'okr_mis_objetivos', 'okr_registrar_checkin', 'okr_resultados_cierre']);
    for (const t of okr) {
      expect(t.risk).toBe(t.name === 'okr_marcar_hito' || t.name === 'okr_registrar_checkin' ? 'write' : 'read');
      expect(groupOf(t)).toBe(t.risk === 'write' ? 'okr-escritura' : 'okr-consulta');
    }
    expect(GROUPS).toEqual(expect.arrayContaining(['okr-consulta', 'okr-escritura']));
  });

  it('no existe ninguna herramienta para aprobar, devolver, cerrar, crear ni borrar objetivos', () => {
    const { registry } = build();
    const names = registry.list().filter((t) => t.connector === 'okr').map((t) => t.name).join(' ');
    expect(names).not.toMatch(/aprobar|devolver|cerrar_|crear|borrar|eliminar|asignar|compartir|importar|verificar/);
  });

  it('mis_objetivos y detalle devuelven los datos del cliente', async () => {
    const { registry } = build();
    const r = await registry.get('okr_mis_objetivos').execute({});
    expect(r.quarter).toBe('2027-Q1');
    expect(r.count).toBe(2);
    expect(r.objectives[0].krs).toHaveLength(3);
    const d = await registry.get('okr_detalle_objetivo').execute({ objetivoId: 'okr1' });
    expect(d.title).toContain('Business Line');
    await expect(registry.get('okr_detalle_objetivo').execute({ objetivoId: 'no-existe' })).rejects.toMatchObject({ status: 404 });
  });

  it('planificación y resultados de cierre', async () => {
    const { registry } = build();
    const p = await registry.get('okr_estado_planificacion').execute({ trimestre: '2027-Q1' });
    expect(p.planningWindow).toEqual({ start: '2027-01-01', end: '2027-01-15' });
    const c = await registry.get('okr_resultados_cierre').execute({ limite: 4 });
    expect(c.results[0].quarter).toBe('2026-Q4');
  });

  it('el esquema rechaza un trimestre mal formado y un límite fuera de rango', () => {
    const { registry } = build();
    const mis = registry.get('okr_mis_objetivos');
    expect(mis.input.safeParse({ trimestre: '2027-Q5' }).success).toBe(false);
    expect(mis.input.safeParse({ trimestre: '2027-Q1' }).success).toBe(true);
    expect(mis.input.safeParse({}).success).toBe(true);
    expect(registry.get('okr_resultados_cierre').input.safeParse({ limite: 99 }).success).toBe(false);
    expect(registry.get('okr_resultados_cierre').input.parse({}).limite).toBe(4);
  });
});

describe('escritura de OKR', () => {
  const setup = (groups = ['base', 'okr-consulta', 'okr-escritura'], messages = []) => {
    const { client, registry } = build();
    const model = stubModel(...messages);
    const audit = new MemoryAudit();
    const orchestrator = new Orchestrator({ model, registry, audit, config, systemPrompt: 'test' });
    const session = new Session('s1', 'alex');
    session.groups = groups;
    const out = [];
    return { client, registry, model, audit, orchestrator, session, out, emit: (m) => out.push(m), last: (t) => out.filter((m) => m.type === t).at(-1) };
  };
  const sum = (registry, name, args) => registry.get(name).summarize(args);

  it('el resumen de la confirmación nombra el KR, el objetivo, el mes y lo que se registra', async () => {
    const { registry } = setup();
    const t = await sum(registry, 'okr_registrar_checkin', { objetivoId: 'okr1', krId: 'kr1', mes: '2027-02', valor: 70.5, prevision: 'en_riesgo', comentario: 'Retraso del proveedor' });
    expect(t).toContain('febrero de 2027');
    expect(t).toContain('«100 % de los pedidos con Business Line»');
    expect(t).toContain('«Pedidos por Business Line y Revenue Stream en Salesforce»');
    expect(t).toContain('valor 70,5 %');
    expect(t).toContain('previsión: en riesgo');
    expect(t).toContain('«Retraso del proveedor»');
  });

  it('rechaza antes de pedir confirmación lo que MyRAYPA no admitiría', async () => {
    const { registry } = setup();
    const chk = (a) => sum(registry, 'okr_registrar_checkin', { objetivoId: 'okr1', krId: 'kr1', valor: 1, ...a });
    await expect(chk({ krId: 'kr2' })).rejects.toThrow(/hito/);
    await expect(chk({ krId: 'kr3' })).rejects.toThrow(/BI/);
    await expect(chk({ krId: 'kr4' })).rejects.toThrow(/no pertenece/);
    await expect(sum(registry, 'okr_registrar_checkin', { objetivoId: 'okr2', krId: 'kr4', valor: 3 })).rejects.toThrow(/no está aprobado/);
    await expect(sum(registry, 'okr_registrar_checkin', { objetivoId: 'okr1', krId: 'kr1' })).rejects.toThrow(/Falta qué registrar/);
    await expect(sum(registry, 'okr_marcar_hito', { objetivoId: 'okr1', krId: 'kr1', cumplido: true })).rejects.toThrow(/no es un hito/);
  });

  it('un KR del BI admite previsión y comentario, sin valor', async () => {
    const { registry } = setup();
    const t = await sum(registry, 'okr_registrar_checkin', { objetivoId: 'okr1', krId: 'kr3', prevision: 'en_camino' });
    expect(t).toContain('previsión: va en camino');
  });

  it('no escribe nada hasta que el usuario confirma, y luego lo hace con el mes y el valor pedidos', async () => {
    const s = setup(undefined, [
      [use('okr_registrar_checkin', { objetivoId: 'okr1', krId: 'kr1', mes: '2027-02', valor: 70, comentario: 'Mejora' })],
      [{ type: 'text', text: 'Registrado.' }],
    ]);
    await s.orchestrator.handleUserText(s.session, { text: 'pon un 70 en el primero', requestId: 'r1' }, s.emit);
    const req = s.last('confirm_request');
    expect(req.summary).toContain('febrero de 2027');
    expect(s.client.okrCalls).toEqual([]);
    await s.orchestrator.handleConfirm(s.session, { actionId: req.actionId, accepted: true }, s.emit);
    expect(s.client.okrCalls).toEqual([['checkin', 'kr1', { period: '2027-02', value: 70, comment: 'Mejora' }]]);
    expect(s.audit.of('tool_call_start').some((e) => e.tool === 'okr_registrar_checkin')).toBe(true);
  });

  it('si cancela, no se escribe', async () => {
    const s = setup(undefined, [[use('okr_marcar_hito', { objetivoId: 'okr1', krId: 'kr2', cumplido: true })], [{ type: 'text', text: 'Vale.' }]]);
    await s.orchestrator.handleUserText(s.session, { text: 'marca el hito' }, s.emit);
    const req = s.last('confirm_request');
    expect(req.summary).toContain('marcar como cumplido el hito «Revenue Stream en el flujo de pedido»');
    await s.orchestrator.handleConfirm(s.session, { actionId: req.actionId, accepted: false }, s.emit);
    expect(s.client.okrCalls).toEqual([]);
  });

  it('el hito se marca al confirmar', async () => {
    const s = setup(undefined, [[use('okr_marcar_hito', { objetivoId: 'okr1', krId: 'kr2', cumplido: true, evidencia: 'Acta firmada' })], [{ type: 'text', text: 'Hecho.' }]]);
    await s.orchestrator.handleUserText(s.session, { text: 'marca el hito' }, s.emit);
    await s.orchestrator.handleConfirm(s.session, { actionId: s.last('confirm_request').actionId, accepted: true }, s.emit);
    expect(s.client.okrCalls).toEqual([['milestone', 'kr2', { done: true, evidence: 'Acta firmada' }]]);
  });

  it('con solo okr-consulta no se ofrecen ni se ejecutan las de escritura', async () => {
    const s = setup(['base', 'okr-consulta'], [[use('okr_registrar_checkin', { objetivoId: 'okr1', krId: 'kr1', valor: 5 })], [{ type: 'text', text: 'No puedo.' }]]);
    await s.orchestrator.handleUserText(s.session, { text: 'pon un 5' }, s.emit);
    const names = s.model.calls[0].tools.map((t) => t.name);
    expect(names).toContain('okr_mis_objetivos');
    expect(names).not.toContain('okr_registrar_checkin');
    expect(s.last('confirm_request')).toBeUndefined();
    expect(s.client.okrCalls).toEqual([]);
  });

  it('el modo pausa bloquea la escritura de OKR', async () => {
    const { client, registry } = build();
    const orch = new Orchestrator({ model: stubModel([use('okr_marcar_hito', { objetivoId: 'okr1', krId: 'kr2', cumplido: true })], [{ type: 'text', text: 'ok' }]), registry, audit: new MemoryAudit(), config, systemPrompt: 't', pause: { active: true, message: () => 'En pausa.' } });
    const session = new Session('s2', 'alex');
    session.groups = ['base', 'okr-consulta', 'okr-escritura'];
    const out = [];
    await orch.handleUserText(session, { text: 'marca' }, (m) => out.push(m));
    expect(client.okrCalls).toEqual([]);
    expect(out.some((m) => m.type === 'confirm_request')).toBe(false);
  });
});

describe('cliente HTTP de OKR', () => {
  it('llama a las rutas de OKR con el usuario que actúa y el trimestre', async () => {
    const fetchImpl = vi.fn(async () => json({ ok: true }));
    const c = new HttpMyraypaClient({ baseUrl: 'http://srv/api', token: 'tok', fetchImpl });
    await runAsUser('ana@raypa.com', async () => {
      await c.okrObjectives({ quarter: '2027-Q1' });
      await c.okrObjective('a/b');
      await c.okrPlanning({});
      await c.okrClosed({ limit: 3 });
    });
    const urls = fetchImpl.mock.calls.map(([u]) => String(u));
    expect(urls).toEqual([
      'http://srv/api/assistant/okr/objectives?quarter=2027-Q1',
      'http://srv/api/assistant/okr/objectives/a%2Fb',
      'http://srv/api/assistant/okr/planning',
      'http://srv/api/assistant/okr/results/closed?limit=3',
    ]);
    expect(fetchImpl.mock.calls[0][1].headers['X-Assistant-User']).toBe('ana@raypa.com');
    expect(fetchImpl.mock.calls[0][1].method).toBe('GET');
  });

  it('check-in e hito van por PUT con el cuerpo JSON', async () => {
    const fetchImpl = vi.fn(async () => json({ ok: true }));
    const c = new HttpMyraypaClient({ baseUrl: 'http://srv/api', token: 'tok', fetchImpl });
    await c.okrCheckin('k1', { period: '2027-02', value: 5 });
    await c.okrMilestone('k2', { done: true });
    const [[u1, i1], [u2, i2]] = fetchImpl.mock.calls;
    expect(String(u1)).toBe('http://srv/api/assistant/okr/krs/k1/checkin');
    expect(i1.method).toBe('PUT');
    expect(JSON.parse(i1.body)).toEqual({ period: '2027-02', value: 5 });
    expect(String(u2)).toBe('http://srv/api/assistant/okr/krs/k2/milestone');
    expect(JSON.parse(i2.body)).toEqual({ done: true });
  });

  it('un 403 del módulo OKR llega como error legible', async () => {
    const c = new HttpMyraypaClient({ baseUrl: 'http://srv', token: 't', fetchImpl: async () => json({ message: 'No tienes acceso al módulo de Objetivos trimestrales' }, 403) });
    await expect(c.okrObjectives()).rejects.toMatchObject({ status: 403, message: expect.stringContaining('módulo de Objetivos') });
  });
});

describe('permisos y orquestador', () => {
  const setup = (groups, messages) => {
    const { client, registry } = build();
    const model = stubModel(...messages);
    const orchestrator = new Orchestrator({ model, registry, audit: new MemoryAudit(), config, systemPrompt: 'test' });
    const session = new Session('s1', 'alex');
    session.groups = groups;
    return { model, orchestrator, session, out: [], client };
  };

  it('sin okr-consulta el modelo no recibe las herramientas de OKR', async () => {
    const s = setup(['base', 'tickets'], [[{ type: 'text', text: 'ok' }]]);
    await s.orchestrator.handleUserText(s.session, { text: 'hola' }, (m) => s.out.push(m));
    expect(s.model.calls[0].tools.map((t) => t.name).filter((n) => n.startsWith('okr_'))).toEqual([]);
  });

  it('con okr-consulta las recibe, y una llamada sin el grupo no se ejecuta', async () => {
    const con = setup(['base', 'okr-consulta'], [[{ type: 'text', text: 'ok' }]]);
    await con.orchestrator.handleUserText(con.session, { text: 'hola' }, (m) => con.out.push(m));
    expect(con.model.calls[0].tools.map((t) => t.name)).toContain('okr_mis_objetivos');

    const sin = setup(['base', 'tickets'], [[use('okr_mis_objetivos', {})], [{ type: 'text', text: 'no puedo' }]]);
    const spy = vi.spyOn(sin.client, 'okrObjectives');
    await sin.orchestrator.handleUserText(sin.session, { text: 'mis okr' }, (m) => sin.out.push(m));
    expect(spy).not.toHaveBeenCalled();
    expect(JSON.stringify(sin.model.calls[1].messages.at(-1))).toContain('no tiene acceso');
  });

  it('con el grupo, la herramienta se ejecuta y el resultado vuelve al modelo', async () => {
    const s = setup(['base', 'okr-consulta'], [[use('okr_mis_objetivos', {})], [{ type: 'text', text: 'Vas al 55 %.' }]]);
    await s.orchestrator.handleUserText(s.session, { text: '¿cómo van mis okr?' }, (m) => s.out.push(m));
    expect(JSON.stringify(s.model.calls[1].messages.at(-1))).toContain('Business Line');
  });

  it('la revisión automática no ve OKR: su filtro solo admite conectores myraypa y github', () => {
    const { registry } = build();
    const reads = (t) => t.risk === 'read' && (t.connector === 'myraypa' || t.connector === 'github');
    expect(registry.list().filter(reads).some((t) => t.connector === 'okr')).toBe(false);
    expect(canUse(['base', 'tickets', 'agentes', 'google'], registry.get('okr_mis_objetivos'))).toBe(false);
  });
});

describe('instrucciones del modelo', () => {
  it('el bloque de OKR solo aparece cuando la persona tiene el grupo', () => {
    expect(buildSystemPrompt({ okr: true })).toContain('okr_mis_objetivos');
    expect(buildSystemPrompt({ okr: true })).toContain('okr_registrar_checkin');
    expect(buildSystemPrompt({ okr: true })).toContain('No puedes crear, editar, aprobar, devolver ni cerrar');
    expect(buildSystemPrompt({})).not.toContain('okr_mis_objetivos');
    expect(buildSystemPrompt({ google: true, okr: true })).toContain('google_agenda_eventos');
  });
});
