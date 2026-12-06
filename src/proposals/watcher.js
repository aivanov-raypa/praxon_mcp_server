import { ReviewScope } from './scope.js';

/**
 * New-ticket watcher: every few minutes it asks MyRAYPA which tickets have been created since the cutoff mark
 * and reviews only the new ones that have "settled" (created a few minutes ago, in case they are edited right after).
 * It doesn't need MyRAYPA to notify Praxon, and on startup it picks up what was created while it was off.
 * It also looks again at an already-reviewed ticket if someone comments on it later (with cooldown and maximum count).
 * The review of each batch is the usual one: it only queries and proposes, nothing runs without approval.
 */
export class TicketWatcher {
  #myraypa;
  #triage;
  #reviewed;
  #config;
  #now;
  #scope;
  #onBriefing;
  #timer = null;
  #first = null;
  #busy = false;

  constructor({ myraypa, triage, reviewed, config, scope = null, now = Date.now, onBriefing = () => {} }) {
    this.#scope = scope ?? new ReviewScope({ myraypa, reviewed, config, now });
    this.#myraypa = myraypa;
    this.#triage = triage;
    this.#reviewed = reviewed;
    this.#config = config;
    this.#now = now;
    this.#onBriefing = onBriefing;
  }

  /** Latest creation date of the already-resolved initial portion (oldest first). */
  #resolvedUntil(tickets) {
    let last = null;
    for (const t of tickets) {
      if (!this.#reviewed.isDone(t.id)) break;
      last = t.creado;
    }
    return last;
  }

  /** One pass. Returns a summary of what was done (for logs and tests). */
  async tick() {
    if (this.#busy || this.#triage.running) return { omitido: true };
    this.#busy = true;
    try {
      const now = this.#now();
      const settleMs = this.#config.TRIAGE_WATCH_SETTLE_MINUTES * 60_000;
      const { tickets: all } = await this.#myraypa.listTickets({ creadosDesde: this.#reviewed.desde, mostrar: 'abiertos', limit: 50 });
      const tickets = all.filter((t) => t.creado);

      const ready = tickets.filter((t) => !this.#reviewed.isDone(t.id) && now - Date.parse(t.creado) >= settleMs);
      //  New ones first; then already-reviewed ones with a new comment. All in one bounded batch.
      const comentados = await this.#scope.commented().catch((err) => (console.error('[vigilante]', 'comentarios:', err.message), []));
      const batch = [...ready.map((t) => ({ id: t.id, titulo: t.titulo, proyecto: t.proyecto })), ...comentados].slice(0, this.#config.TRIAGE_WATCH_BATCH);
      let revisados = 0;
      if (batch.length) {
        try {
          const b = await this.#triage.runTickets({
            user: this.#config.PRAXON_USER,
            tickets: batch,
            trigger: batch.every((t) => t.motivo === 'comentario nuevo') ? 'comentario' : 'nuevo',
          });
          if (b.omitida) return { omitido: true };
          await this.#scope.markDone(batch);
          revisados = batch.length;
          if (b.acciones?.length) this.#onBriefing(b);
        } catch (err) {
          for (const t of batch) this.#reviewed.fail(t.id);
          console.error('[vigilante]', `no se han podido revisar ${batch.map((t) => t.id).join(', ')}:`, err.message);
        }
      }
      this.#reviewed.advance(this.#resolvedUntil(tickets));
      await this.#reviewed.save();
      return { nuevos: ready.length, comentados: comentados.length, revisados };
    } finally {
      this.#busy = false;
    }
  }

  start() {
    if (this.#timer) return;
    const run = () => this.tick().catch((err) => console.error('[vigilante]', err.message));
    this.#timer = setInterval(run, this.#config.TRIAGE_WATCH_MINUTES * 60_000);
    this.#timer.unref();
    this.#first = setTimeout(run, 5_000); //  on startup, picks up what was created while it was off
    this.#first.unref();
  }

  stop() {
    clearInterval(this.#timer);
    clearTimeout(this.#first);
    this.#timer = null;
    this.#first = null;
  }
}
