import { describe, expect, it } from 'vitest';
import { BudgetGuard, BudgetError, GuardedModel, costeEur, precios } from '../../src/safety/budget.js';
import { UsageTracker } from '../../src/usage/tracker.js';
import { MemoryAudit } from '../../src/audit/log.js';
import { AnthropicModel } from '../../src/model/anthropic.js';
import { ScriptedModel } from '../../src/model/scripted.js';
import { Triage } from '../../src/proposals/triage.js';
import { ProposalStore } from '../../src/proposals/store.js';
import { createPanels } from '../../src/server/panels.js';
import { loadConfig } from '../../src/config.js';
import { config as baseConfig, setup, stubModel } from '../support/helpers.js';

const cfg = loadConfig({ PRAXON_TOKEN: 'token-largo-123456' });
const MODELO = 'claude-sonnet-5-5';
// With the default prices, 1 million output tokens cost 10 USD x 0.9 = 9 €.
const salida = (millones) => ({ model: MODELO, output: millones * 1_000_000 });

function montar({ now = () => Date.UTC(2026, 9, 27, 10, 0), config = {} } = {}) {
  const tracker = new UsageTracker(null, { now });
  const audit = new MemoryAudit();
  const guard = new BudgetGuard({ tracker, config: { ...cfg, ...config }, audit, now });
  return { tracker, audit, guard };
}

describe('cost', () => {
  it('converts tokens to euros using the price table', () => {
    const p = precios(cfg);
    expect(costeEur({ output: 1_000_000 }, p)).toBeCloseTo(9, 5);
    expect(costeEur({ input: 1_000_000 }, p)).toBeCloseTo(1.8, 5);
    expect(costeEur({ cacheRead: 1_000_000 }, p)).toBeCloseTo(0.18, 5);
    expect(costeEur({ cacheWrite: 1_000_000 }, p)).toBeCloseTo(2.25, 5);
  });
});

describe('daily cap tiers (5 €)', () => {
  it('normal, warning (70 %), trimming (90 %) and cutoff (100 %)', () => {
    const t = montar();
    expect(t.guard.status().nivel).toBe('normal');
    t.tracker.recordModel(salida(0.4)); // 3,60 € = 72 %
    expect(t.guard.status()).toMatchObject({ nivel: 'aviso', topeEur: 5 });
    t.tracker.recordModel(salida(0.1)); // 4,50 € = 90 %
    expect(t.guard.status().nivel).toBe('recorte');
    t.tracker.recordModel(salida(0.06)); // 5,04 € = 100 %+
    expect(t.guard.status().nivel).toBe('corte');
  });

  it('the warning blocks nothing', () => {
    const t = montar();
    t.tracker.recordModel(salida(0.4));
    for (const uso of ['conversacion', 'revision', 'resumen']) expect(t.guard.blocks(uso)).toBeNull();
  });

  it('trimming stops background tasks but lets conversation continue', () => {
    const t = montar();
    t.tracker.recordModel({ ...salida(0.5), uso: 'conversacion' });
    expect(t.guard.blocks('conversacion')).toBeNull();
    expect(t.guard.blocks('revision')).toMatch(/tareas automáticas están paradas/);
    expect(t.guard.blocks('resumen')).toMatch(/tareas automáticas están paradas/);
  });

  it('the cutoff blocks model calls and says how to raise the cap', () => {
    const t = montar();
    t.tracker.recordModel(salida(0.6));
    expect(() => t.guard.check('conversacion')).toThrow(BudgetError);
    expect(t.guard.blocks('conversacion')).toMatch(/tope de gasto diario.*BUDGET_DAILY_EUR/);
  });

  it('with cap 0 there is no spending limit', () => {
    const t = montar({ config: { BUDGET_DAILY_EUR: 0 } });
    t.tracker.recordModel(salida(5));
    expect(t.guard.status().nivel).toBe('normal');
    expect(t.guard.blocks('conversacion')).toBeNull();
  });

  it('the next day (Madrid) it starts over', () => {
    let ahora = Date.UTC(2026, 9, 27, 21, 0); // 22:00 in Madrid
    const t = montar({ now: () => ahora });
    t.tracker.recordModel(salida(0.6));
    expect(t.guard.status().nivel).toBe('corte');
    ahora = Date.UTC(2026, 9, 27, 23, 30); // 00:30 on the 28th in Madrid
    expect(t.guard.status().nivel).toBe('normal');
    expect(t.guard.blocks('conversacion')).toBeNull();
  });
});

describe('own budget of the automatic review', () => {
  it('runs out separately: blocks reviews even if the total is low, and conversation continues', () => {
    const t = montar();
    t.tracker.recordModel({ ...salida(0.17), uso: 'revision' }); // 1,53 € >= 1,5 €
    expect(t.guard.status().nivel).toBe('normal');
    expect(t.guard.blocks('revision')).toMatch(/presupuesto de hoy/);
    expect(t.guard.blocks('conversacion')).toBeNull();
  });
});

describe('call limit', () => {
  it('per minute: blocks at the maximum and frees up over time', () => {
    let ahora = Date.UTC(2026, 9, 27, 10, 0);
    const t = montar({ now: () => ahora, config: { BUDGET_MAX_CALLS_PER_MIN: 3 } });
    for (let i = 0; i < 3; i++) t.guard.check();
    expect(() => t.guard.check()).toThrow(/último minuto/);
    ahora += 61_000;
    expect(() => t.guard.check()).not.toThrow();
  });

  it('per hour, and blocked calls do not count', () => {
    let ahora = Date.UTC(2026, 9, 27, 10, 0);
    const t = montar({ now: () => ahora, config: { BUDGET_MAX_CALLS_PER_MIN: 0, BUDGET_MAX_CALLS_PER_HOUR: 2 } });
    t.guard.check();
    t.guard.check();
    for (let i = 0; i < 5; i++) expect(() => t.guard.check()).toThrow(/última hora/);
    ahora += 3_601_000;
    expect(() => t.guard.check()).not.toThrow();
    expect(t.guard.status().llamadas.hora).toBe(1);
  });
});

describe('audit log notices', () => {
  it('records each tier only once a day', () => {
    const t = montar();
    t.guard.blocks();
    t.tracker.recordModel(salida(0.4));
    t.guard.blocks();
    t.guard.blocks();
    t.tracker.recordModel(salida(0.1));
    t.guard.blocks();
    t.tracker.recordModel(salida(0.1));
    t.guard.blocks();
    expect(t.audit.of('budget_level').map((e) => e.nivel)).toEqual(['aviso', 'recorte', 'corte']);
    expect(t.audit.of('budget_level')[0]).toMatchObject({ topeEur: 5 });
  });
});

describe('UsageTracker by usage and Madrid day', () => {
  it('separates tokens by usage and by model', () => {
    const t = montar();
    t.tracker.recordModel({ model: 'a', input: 10, uso: 'revision' });
    t.tracker.recordModel({ model: 'a', input: 5 });
    expect(t.tracker.todayTokens('revision').a).toMatchObject({ input: 10, calls: 1 });
    expect(t.tracker.todayTokens().a).toMatchObject({ input: 15 });
    expect(t.tracker.todayTokens('resumen')).toEqual({});
  });
});

describe('GuardedModel', () => {
  it('delegates if allowed and passes the usage; otherwise throws before calling', async () => {
    const t = montar();
    const model = stubModel([{ type: 'text', text: 'hola' }]);
    const g = new GuardedModel(model, t.guard);
    const out = [];
    for await (const ev of g.stream({ messages: [], uso: 'revision' })) out.push(ev);
    expect(out.at(-1).type).toBe('message');
    expect(model.calls[0].uso).toBe('revision');
    t.tracker.recordModel(salida(0.6));
    const bloqueado = stubModel([{ type: 'text', text: 'no debe salir' }]);
    await expect((async () => { for await (const _ of new GuardedModel(bloqueado, t.guard).stream({ messages: [] })); })()).rejects.toBeInstanceOf(BudgetError);
    expect(bloqueado.calls).toHaveLength(0);
  });

  it('AnthropicModel records the usage in the counter', async () => {
    const usos = [];
    const client = {
      messages: {
        stream: () => ({
          async *[Symbol.asyncIterator]() {},
          async finalMessage() { return { model: MODELO, content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 3 } }; },
        }),
      },
    };
    const m = new AnthropicModel({ client, onUsage: (u) => usos.push(u) });
    for await (const _ of m.stream({ system: 's', messages: [{ role: 'user', content: 'hola' }], tools: [], model: MODELO, uso: 'revision' }));
    expect(usos[0]).toMatchObject({ input: 7, output: 3, uso: 'revision' });
  });
});

describe('what stops working', () => {
  it('the automatic review is not launched (nor is the model called) and returns the reason', async () => {
    const s = setup();
    const model = stubModel([{ type: 'text', text: 'no' }]);
    const triage = new Triage({ model, registry: s.registry, audit: s.audit, store: new ProposalStore(null), config: { ...baseConfig, ...cfg }, budget: { blocks: (uso) => (uso === 'revision' ? 'Presupuesto agotado' : null) } });
    const r = await triage.run({ user: 'alex', trigger: 'manual' });
    expect(r.omitida).toBe('Presupuesto agotado');
    expect(model.calls).toHaveLength(0);
  });

  it('in a conversation, the user hears the reason and not a generic error', async () => {
    const t = montar();
    t.tracker.recordModel(salida(0.6));
    const s = setup({ model: new GuardedModel(new ScriptedModel(), t.guard) });
    await s.orchestrator.handleUserText(s.session, { text: '¿Qué hay abierto en calibraciones?' }, s.emit);
    const err = s.last('error');
    expect(err.message).toMatch(/tope de gasto diario/);
  });
});

describe('Status panel', () => {
  const owner = { kind: 'device', user: 'alex', email: 'alex@raypa.com', deviceId: 'd1' };
  const fila = async (tracker, extra = {}) => {
    const t = montar();
    const s = setup();
    const panels = createPanels({
      config: { MODEL_PROVIDER: 'scripted', VOICE_PROVIDER: 'none', STT_PROVIDER: 'none', MERGE_ALLOWED_USERS: ['alex@raypa.com'], HOST: '127.0.0.1' },
      budget: t.guard, myraypa: s.myraypa, audit: s.audit, registry: s.registry, toolControl: { set() {} }, isOwner: () => true,
    });
    tracker?.(t.tracker);
    return (await panels.get({ panel: 'status' }, owner)).secciones.flatMap((x) => x.filas).find((f) => f.id === 'presupuesto');
  };

  it('shows spend, cap, reviews and calls, with the tier status', async () => {
    const normal = await fila();
    expect(normal.titulo).toBe('Tope de gasto diario');
    expect(normal.detalle).toMatch(/0,00 € de 5,00 € hoy \(0 %\).*revisiones 0,00 € de 1,50 €.*llamadas 0\/120.*0\/600/);
    expect(normal.chips[0]).toMatchObject({ texto: 'NORMAL', estado: 'ok' });
    const corte = await fila((tr) => tr.recordModel(salida(0.6)));
    expect(corte.chips[0]).toMatchObject({ texto: 'CORTADO', estado: 'error' });
  });
});

describe('per-person limit', () => {
  const mk = (cfg = {}) => new BudgetGuard({ tracker: { todayTokens: () => ({}) }, config: { BUDGET_USER_MAX_CALLS_PER_MIN: 2, BUDGET_USER_MAX_CALLS_PER_HOUR: 3, BUDGET_USER_MAX_CALLS_PER_DAY: 4, ...cfg }, now: () => t });
  let t = Date.parse('2026-12-07T10:00:00Z');
  it('one person exhausts their limit without affecting another', () => {
    const g = mk();
    g.checkUser('sf:o:ana');
    g.checkUser('sf:o:ana');
    expect(() => g.checkUser('sf:o:ana')).toThrow(/muy rápido/);
    expect(() => g.checkUser('sf:o:beto')).not.toThrow();
    t += 61_000;
    g.checkUser('sf:o:ana');
    t += 61_000;
    expect(() => g.checkUser('sf:o:ana')).toThrow(/por hora/);
    t += 3_600_000;
    g.checkUser('sf:o:ana');
    expect(() => g.checkUser('sf:o:ana')).toThrow(/de hoy/);
  });
  it('without an owner it does not limit and 0 disables', () => {
    const g = mk({ BUDGET_USER_MAX_CALLS_PER_MIN: 0, BUDGET_USER_MAX_CALLS_PER_HOUR: 0, BUDGET_USER_MAX_CALLS_PER_DAY: 0 });
    for (let i = 0; i < 50; i++) g.checkUser('x');
    g.checkUser(undefined);
  });
});
