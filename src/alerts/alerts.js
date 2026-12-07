/**
 * Security and availability alerts sent by email. Rules look at the audit events as they are written:
 * some alert on every occurrence (admin created/removed, pause, spending cap), others when a count inside a window is exceeded
 * (forged tickets, failed logins, floods). A rule that already alerted stays quiet for `cooldownMs` and says how many events it skipped.
 * Alerting never breaks the audit or the request that caused the event: every failure is swallowed (and printed).
 *
 * A server that is down cannot tell anyone: for that there is the heartbeat (heartbeat.js) and an external monitor.
 */
const MIN = 60_000;

/** `count` events of `event` (optionally with `reason`) inside `windowMinutes` raise the alert. count 1 = every occurrence. */
export const RULES = [
  { id: 'ticket_forged', title: 'Tickets de Salesforce con firma falsa', match: (e) => e.event === 'ticket_rejected' && e.reason === 'signature', count: 10, windowMinutes: 10 },
  { id: 'ticket_rejected', title: 'Muchos tickets de Salesforce rechazados', match: (e) => e.event === 'ticket_rejected', count: 40, windowMinutes: 10 },
  { id: 'sf_oauth_failed', title: 'Fallos repetidos al conectar cuentas de Salesforce', match: (e) => e.event === 'sf_oauth_failed', count: 5, windowMinutes: 10 },
  { id: 'sf_oauth_mismatch', title: 'Una autorización de Salesforce pertenecía a otra cuenta (posible intento de enlazar una cuenta ajena)', match: (e) => e.event === 'sf_oauth_failed' && e.reason === 'la cuenta autorizada no es la del usuario', count: 1, windowMinutes: 1, cooldown: false },
  { id: 'auth_failed', title: 'Intentos de acceso fallidos al WebSocket', match: (e) => e.event === 'auth_failed', count: 10, windowMinutes: 10 },
  { id: 'admin_login_failed', title: 'Intentos fallidos de entrar en la consola de administración', match: (e) => e.event === 'admin_login_failed' || e.event === 'admin_code_failed', count: 5, windowMinutes: 10 },
  { id: 'connection_flood', title: 'Una conexión ha inundado el servidor de mensajes', match: (e) => e.event === 'connection_flood', count: 1, windowMinutes: 1 },
  { id: 'admin_changed', title: 'Cambio en los administradores de la consola', match: (e) => ['admin_created', 'admin_removed', 'admin_unlocked'].includes(e.event), count: 1, windowMinutes: 1, cooldown: false },
  { id: 'pause', title: 'Se ha activado o desactivado la pausa de emergencia', match: (e) => e.event === 'pause_on' || e.event === 'pause_off', count: 1, windowMinutes: 1, cooldown: false },
  { id: 'budget', title: 'Cambio de nivel en el tope de gasto del modelo', match: (e) => e.event === 'budget_level', count: 1, windowMinutes: 1 },
];

/** Only these fields travel in the email: never texts, arguments or results. */
const SAFE_FIELDS = ['event', 'reason', 'remote', 'org', 'user', 'nivel', 'gastoEur', 'topeEur', 'tool'];
const pick = (e) => Object.fromEntries(SAFE_FIELDS.filter((k) => e[k] !== undefined).map((k) => [k, String(e[k]).slice(0, 80)]));

export class AlertService {
  #mailer;
  #to;
  #cooldownMs;
  #now;
  #rules;
  #hits = new Map(); // rule id -> timestamps inside the window
  #last = new Map(); // rule id -> { at, skipped }
  #name;
  #sink = null;
  #lastAt = 0;

  constructor({ mailer, to, cooldownMinutes = 30, now = Date.now, rules = RULES, name = 'Praxon' } = {}) {
    this.#mailer = mailer;
    this.#to = to;
    this.#cooldownMs = cooldownMinutes * MIN;
    this.#now = now;
    this.#rules = rules;
    this.#name = name;
  }

  get enabled() {
    return Boolean(this.#mailer && this.#to?.length);
  }

  /** How many addresses receive the emails (never the addresses themselves). */
  get recipients() {
    return this.#to?.length ?? 0;
  }

  /** When the last alert was raised since this process started (0 = none): the console's bell uses it to know when to look again. */
  get lastRaisedAt() {
    return this.#lastAt;
  }

  /** The rules in a form the console can show. */
  get rules() {
    return this.#rules.map((r) => ({ id: r.id, title: r.title, count: r.count, windowMinutes: r.windowMinutes }));
  }

  /** Where every raised alert is also recorded (the audit): the console's bell reads it, with or without email configured. */
  setSink(fn) {
    this.#sink = typeof fn === 'function' ? fn : null;
  }

  /** Looks at one audit event. Never throws. Rules are evaluated even without email: the bell in the console still shows them. */
  observe(event) {
    if (!event || typeof event.event !== 'string') return;
    const t = this.#now();
    for (const rule of this.#rules) {
      if (!rule.match(event)) continue;
      const hits = (this.#hits.get(rule.id) ?? []).filter((x) => t - x < rule.windowMinutes * MIN);
      hits.push(t);
      // Raising needs only `count` timestamps: during the cooldown the list would otherwise grow with the event rate (flood = quadratic CPU).
      if (hits.length > rule.count) hits.splice(0, hits.length - rule.count);
      this.#hits.set(rule.id, hits);
      if (hits.length >= rule.count) this.#raise(rule, hits.length, event, t);
    }
  }

  #raise(rule, count, event, t) {
    const last = this.#last.get(rule.id);
    if (rule.cooldown !== false && last && t - last.at < this.#cooldownMs) {
      last.skipped += 1;
      return;
    }
    const skipped = last?.skipped ?? 0;
    this.#last.set(rule.id, { at: t, skipped: 0 });
    this.#hits.set(rule.id, []);
    this.#lastAt = t;
    try {
      this.#sink?.({ rule: rule.id, title: rule.title, count, windowMinutes: rule.windowMinutes, skipped, emailed: this.enabled, last: pick(event) });
    } catch (err) {
      console.error('[avisos] no se pudo registrar el aviso:', err.message);
    }
    const lines = [
      rule.title,
      '',
      rule.count > 1 ? `${count} eventos en ${rule.windowMinutes} minutos.` : 'Evento registrado.',
      skipped ? `Desde el último aviso se han omitido ${skipped} avisos iguales.` : null,
      '',
      `Último evento: ${JSON.stringify(pick(event))}`,
      '',
      'Qué hacer: docs/incidentes.md. La pausa de emergencia está en la consola de administración.',
    ].filter((l) => l !== null);
    this.send(rule.title, lines.join('\n'));
  }

  /** A notice that repeats (e.g. every restart of a crash loop): at most one per cooldown for each `id`. */
  notice(id, subject, text) {
    const t = this.#now();
    const last = this.#last.get(id);
    if (last && t - last.at < this.#cooldownMs) return Promise.resolve();
    this.#last.set(id, { at: t, skipped: 0 });
    return this.send(subject, text);
  }

  /** Free-form notice (start, audit failure, ...). Fire and forget. */
  send(subject, text) {
    if (!this.enabled) return Promise.resolve();
    return Promise.resolve()
      .then(() => this.#mailer.send({ to: this.#to.join(','), subject: `[${this.#name}] ${subject}`, text }))
      .catch((err) => console.error('[avisos] no se pudo enviar el correo:', err.message));
  }
}

/** Wraps an audit: every written event is observed, and a failed write raises its own alert. The audit keeps behaving as before. */
export function withAlerts(audit, alerts) {
  if (!alerts) return audit;
  // The raised alerts go to the audit as `alert_raised` (written on the unwrapped audit, so they are never evaluated again).
  alerts.setSink((alert) => {
    Promise.resolve(audit.record({ event: 'alert_raised', ...alert })).catch((err) => console.error('[avisos] no se pudo registrar el aviso:', err.message));
  });
  let lastFailure = 0;
  return new Proxy(audit, {
    get(target, prop) {
      if (prop === 'record') {
        return async (event) => {
          try {
            const out = await target.record(event);
            try {
              alerts.observe(event);
            } catch (err) {
              console.error('[avisos] fallo al evaluar las reglas:', err.message); // the audit was written: never reported as an audit failure
            }
            return out;
          } catch (err) {
            // The orchestrator refuses to run writes without audit: this must be noticed (at most once every 10 minutes).
            if (Date.now() - lastFailure > 10 * MIN) {
              lastFailure = Date.now();
              alerts.send('No se puede escribir la auditoría', `Praxon no ha podido registrar un evento (${String(event?.event).slice(0, 60)}): ${String(err.message).slice(0, 200)}.\n\nMientras dure, no ejecutará acciones que modifiquen datos. Revisa la base de datos.`);
            }
            throw err;
          }
        };
      }
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
