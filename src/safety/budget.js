/**
 * Model spend cap, inside Praxon (second barrier behind the Anthropic workspace limit).
 *
 * Spend = the day's tokens (counted by UsageTracker from what each call returns) x a configurable price table, in euros.
 * It is an ESTIMATE: the exact figure is the one in the Anthropic console. Tiers over the daily cap (BUDGET_DAILY_EUR):
 *   warning (BUDGET_WARN_PCT, 70 %)  only recorded in the audit and in Estado;
 *   trim    (BUDGET_TRIM_PCT, 90 %)  background tasks stop (automatic review and summaries); the conversation continues;
 *   cutoff  (100 %)                  the model is not called again until the next day.
 * Also: own budget for the automatic review (BUDGET_TRIAGE_DAILY_EUR) and a call limit per minute and per hour
 * (stops loops and anomalous use even if they do not reach the daily cap). 0 disables each limit. The day is Madrid's.
 */
export class BudgetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BudgetError';
  }
}

const NIVELES = ['normal', 'aviso', 'recorte', 'corte'];
const FONDO = new Set(['revision', 'resumen']);
const r2 = (n) => Math.round(n * 100) / 100;
const eur = (n) => `${r2(n).toFixed(2).replace('.', ',')} €`;

export function precios(config) {
  return {
    input: config.COST_INPUT_USD_MTOK ?? 2,
    output: config.COST_OUTPUT_USD_MTOK ?? 10,
    cacheWrite: config.COST_CACHE_WRITE_USD_MTOK ?? 2.5,
    cacheRead: config.COST_CACHE_READ_USD_MTOK ?? 0.2,
    eurPorUsd: config.COST_EUR_PER_USD ?? 0.9,
  };
}

/** Euros that some tokens cost at those prices. */
export function costeEur(t, p) {
  const usd = ((t.input ?? 0) * p.input + (t.output ?? 0) * p.output + (t.cacheWrite ?? 0) * p.cacheWrite + (t.cacheRead ?? 0) * p.cacheRead) / 1_000_000;
  return usd * p.eurPorUsd;
}

export class BudgetGuard {
  #tracker;
  #config;
  #audit;
  #now;
  #onLevel;
  #calls = [];
  #userCalls = new Map();
  #lastLimitLog = new Map();
  #dia = null;
  #nivelAvisado = 0;

  constructor({ tracker, config, audit = null, now = Date.now, onLevel = null }) {
    this.#tracker = tracker;
    this.#config = config;
    this.#audit = audit;
    this.#now = now;
    this.#onLevel = onLevel;
  }

  #gasto(uso) {
    const p = precios(this.#config);
    const porModelo = this.#tracker.todayTokens(uso);
    return Object.values(porModelo).reduce((s, t) => s + costeEur(t, p), 0);
  }

  #nivelDe(gasto, tope) {
    if (!(tope > 0)) return 'normal';
    const pct = (gasto / tope) * 100;
    if (pct >= 100) return 'corte';
    if (pct >= (this.#config.BUDGET_TRIM_PCT ?? 90)) return 'recorte';
    if (pct >= (this.#config.BUDGET_WARN_PCT ?? 70)) return 'aviso';
    return 'normal';
  }

  #llamadas() {
    const t = this.#now();
    this.#calls = this.#calls.filter((x) => t - x < 3_600_000);
    return { minuto: this.#calls.filter((x) => t - x < 60_000).length, hora: this.#calls.length };
  }

  /** Snapshot of the state for the panel and for deciding. */
  status() {
    const tope = this.#config.BUDGET_DAILY_EUR ?? 0;
    const gasto = this.#gasto();
    const topeRev = this.#config.BUDGET_TRIAGE_DAILY_EUR ?? 0;
    return {
      topeEur: tope,
      gastoEur: gasto,
      pct: tope > 0 ? (gasto / tope) * 100 : null,
      nivel: this.#nivelDe(gasto, tope),
      revision: { gastoEur: this.#gasto('revision'), topeEur: topeRev },
      llamadas: { ...this.#llamadas(), maxMinuto: this.#config.BUDGET_MAX_CALLS_PER_MIN ?? 0, maxHora: this.#config.BUDGET_MAX_CALLS_PER_HOUR ?? 0 },
    };
  }

  /** Text for whoever tries to use the model; null if allowed. Does not count the call. */
  blocks(uso = 'conversacion') {
    const s = this.status();
    this.#anotarNivel(s);
    if (s.nivel === 'corte') {
      return `He llegado al tope de gasto diario (${eur(s.gastoEur)} de ${eur(s.topeEur)}). El modelo vuelve a estar disponible mañana; si hace falta antes, se sube BUDGET_DAILY_EUR en el servidor.`;
    }
    if (s.nivel === 'recorte' && FONDO.has(uso)) {
      return `Las tareas automáticas están paradas hoy: llevo el ${Math.round(s.pct)} % del tope diario (${eur(s.gastoEur)} de ${eur(s.topeEur)}). La conversación sigue funcionando.`;
    }
    if (uso === 'revision' && s.revision.topeEur > 0 && s.revision.gastoEur >= s.revision.topeEur) {
      return `La revisión automática ha agotado su presupuesto de hoy (${eur(s.revision.gastoEur)} de ${eur(s.revision.topeEur)}). Se reanuda mañana.`;
    }
    const { minuto, hora, maxMinuto, maxHora } = s.llamadas;
    if (maxMinuto > 0 && minuto >= maxMinuto) return `Demasiadas llamadas al modelo en el último minuto (${minuto}). Espera un momento.`;
    if (maxHora > 0 && hora >= maxHora) return `Demasiadas llamadas al modelo en la última hora (${hora}). Espera un rato o sube BUDGET_MAX_CALLS_PER_HOUR.`;
    return null;
  }

  /**
   * Per-person limit (model calls per minute, hour and day, with BUDGET_USER_MAX_CALLS_*): a single person or a loop of theirs
   * cannot exhaust the global cap and leave everyone else without service. 0 disables each limit. Counts the call if it passes.
   */
  checkUser(owner) {
    if (!owner) return;
    const t = this.#now();
    const mine = (this.#userCalls.get(owner) ?? []).filter((x) => t - x < 86_400_000);
    const n = (ms) => mine.filter((x) => t - x < ms).length;
    const lim = (k, d) => this.#config[k] ?? d;
    const [maxMin, maxHora, maxDia] = [lim('BUDGET_USER_MAX_CALLS_PER_MIN', 40), lim('BUDGET_USER_MAX_CALLS_PER_HOUR', 400), lim('BUDGET_USER_MAX_CALLS_PER_DAY', 1500)];
    let motivo = null;
    if (maxMin > 0 && n(60_000) >= maxMin) motivo = 'Vas muy rápido: espera un momento antes de volver a preguntar.';
    else if (maxHora > 0 && n(3_600_000) >= maxHora) motivo = 'Has llegado a tu límite de consultas por hora. Inténtalo más tarde.';
    else if (maxDia > 0 && mine.length >= maxDia) motivo = 'Has llegado a tu límite de consultas de hoy. Mañana vuelve a estar disponible.';
    if (motivo) {
      this.#userCalls.set(owner, mine);
      // One warning per minute and person: a loop must not flood the audit.
      if (t - (this.#lastLimitLog.get(owner) ?? 0) > 60_000) {
        this.#lastLimitLog.set(owner, t);
        this.#audit?.record({ event: 'user_rate_limited', owner }).catch?.(() => {});
      }
      throw new BudgetError(motivo);
    }
    mine.push(t);
    this.#userCalls.set(owner, mine);
    if (this.#userCalls.size > 5000) for (const [k, v] of this.#userCalls) if (!v.length || t - v.at(-1) > 86_400_000) this.#userCalls.delete(k);
  }

  /** Before each model call: throws BudgetError if it cannot proceed, and counts the call. */
  check(uso = 'conversacion') {
    const motivo = this.blocks(uso);
    if (motivo) throw new BudgetError(motivo);
    this.#calls.push(this.#now());
  }

  #anotarNivel(s) {
    const dia = new Date(this.#now()).toISOString().slice(0, 10);
    if (dia !== this.#dia) {
      this.#dia = dia;
      this.#nivelAvisado = 0;
    }
    const n = NIVELES.indexOf(s.nivel);
    if (n <= this.#nivelAvisado) return;
    this.#nivelAvisado = n;
    const evento = { event: 'budget_level', nivel: s.nivel, gastoEur: r2(s.gastoEur), topeEur: s.topeEur };
    this.#audit?.record(evento).catch?.(() => {});
    try {
      this.#onLevel?.(evento);
    } catch {
      /* a warning must never break a call */
    }
  }
}

/** Wraps a model: before each call it goes through the guard. `uso` ('conversacion' by default, 'revision', 'resumen') is set by the caller. */
export class GuardedModel {
  #model;
  #guard;

  constructor(model, guard) {
    this.#model = model;
    this.#guard = guard;
  }

  async *stream(args) {
    if ((args.uso ?? 'conversacion') === 'conversacion') this.#guard.checkUser(args.owner);
    this.#guard.check(args.uso ?? 'conversacion');
    yield* this.#model.stream(args);
  }
}
