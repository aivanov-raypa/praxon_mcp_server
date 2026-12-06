/**
 * Which tickets Praxon reviews on its own. NEVER the backlog: only (1) tickets created since the cutoff mark (the
 * server start) that have not been reviewed yet and (2) already-reviewed ones that received a new comment
 * (with cooldown and a maximum number of re-reviews). Anything else is reviewed only if the user explicitly asks.
 * Always with a cap per review to bound spending.
 */
export class ReviewScope {
  #myraypa;
  #reviewed;
  #config;
  #now;

  constructor({ myraypa, reviewed, config, now = Date.now }) {
    this.#myraypa = myraypa;
    this.#reviewed = reviewed;
    this.#config = config;
    this.#now = now;
  }

  get reviewed() {
    return this.#reviewed;
  }

  /** Tickets with a new comment on an already-reviewed ticket, ready for another review. */
  async commented() {
    if (!this.#config.TRIAGE_REREVIEW) return [];
    const now = this.#now();
    const { tickets = [] } = await this.#myraypa.listTickets({ comentadosDesde: this.#reviewed.desde, mostrar: 'abiertos', limit: 50 });
    const opts = { cooldownMs: (this.#config.TRIAGE_REREVIEW_COOLDOWN_MINUTES ?? 30) * 60_000, max: this.#config.TRIAGE_MAX_REREVIEWS ?? 3 };
    return tickets
      .filter((t) => this.#reviewed.canRereview(t.id, t.ultimoComentario, now, opts))
      .map((t) => ({ id: t.id, titulo: t.titulo, proyecto: t.proyecto, motivo: 'comentario nuevo' }));
  }

  /**
   * What is pending review, at most `limit`. `settle`: new tickets wait a few minutes in case they are edited right
   * after being created (the watcher); a manually requested review does not wait.
   */
  async pending({ limit, settle = true } = {}) {
    const now = this.#now();
    const settleMs = settle ? this.#config.TRIAGE_WATCH_SETTLE_MINUTES * 60_000 : 0;
    const { tickets = [] } = await this.#myraypa.listTickets({ creadosDesde: this.#reviewed.desde, mostrar: 'abiertos', limit: 50 });
    const nuevos = tickets
      .filter((t) => t.creado && !this.#reviewed.isDone(t.id) && now - Date.parse(t.creado) >= settleMs)
      .map((t) => ({ id: t.id, titulo: t.titulo, proyecto: t.proyecto }));
    const comentados = await this.commented();
    const todos = [...nuevos, ...comentados.filter((c) => !nuevos.some((n) => n.id === c.id))];
    return { batch: todos.slice(0, limit ?? this.#config.TRIAGE_MAX_TICKETS), total: todos.length, nuevos: nuevos.length, comentados: comentados.length };
  }

  /** Successfully reviewed: they are recorded (and re-reviews count). */
  async markDone(tickets) {
    const now = this.#now();
    for (const t of tickets) {
      this.#reviewed.markSeen(t.id, now);
      if (t.motivo === 'comentario nuevo') this.#reviewed.noteRereview(t.id);
    }
    await this.#reviewed.save();
  }
}
