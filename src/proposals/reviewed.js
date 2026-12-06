import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const MAX_SEEN = 1000;
export const MAX_ATTEMPTS = 3;

/**
 * Registry of the new-ticket watcher: since when it watches (cutoff mark) and which tickets it has already reviewed.
 * With no prior file, the cutoff mark is "now" (or `from`): the history is never reviewed all at once.
 * Stored as JSON (if there is a path) so a restart neither repeats nor skips tickets.
 */
export class ReviewedStore {
  #path;
  #data;
  #queue = Promise.resolve();

  constructor(path = null, { from = null, now = Date.now } = {}) {
    this.#path = path;
    let data = null;
    if (path) {
      try {
        data = JSON.parse(readFileSync(path, 'utf8'));
      } catch {
        /*  first time or unreadable file */
      }
    }
    if (data && typeof data.desde === 'string' && !Number.isNaN(Date.parse(data.desde))) {
      this.#data = { desde: data.desde, vistos: data.vistos ?? {}, intentos: data.intentos ?? {}, revisiones: data.revisiones ?? {} };
    } else {
      const start = from && !Number.isNaN(Date.parse(from)) ? new Date(from).toISOString() : new Date(now()).toISOString();
      this.#data = { desde: start, vistos: {}, intentos: {}, revisiones: {} };
      if (path) {
        //  Set right away: if the server restarts before the first review, tickets created in between are not lost.
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify(this.#data), 'utf8');
      }
    }
  }

  get desde() {
    return this.#data.desde;
  }

  isDone(id) {
    return id in this.#data.vistos || (this.#data.intentos[id] ?? 0) >= MAX_ATTEMPTS;
  }

  /** When it was last reviewed (ISO), or null if not recorded (never, or already forgotten). */
  reviewedAt(id) {
    return this.#data.vistos[id] ?? null;
  }

  /**
   * Does an already-reviewed ticket need re-reviewing because someone commented afterwards? Only if it was already reviewed, the last
   * comment is not from the assistant itself and is later than the review, the cooldown has passed and that ticket's maximum
   * re-reviews has not been reached (avoids loops and spending).
   */
  canRereview(id, ultimoComentario, now, { cooldownMs = 0, max = 3 } = {}) {
    const hecho = this.reviewedAt(id);
    if (!hecho || !ultimoComentario?.fecha || ultimoComentario.delAsistente) return false;
    if (Date.parse(ultimoComentario.fecha) <= Date.parse(hecho)) return false;
    if (now - Date.parse(hecho) < cooldownMs) return false;
    return (this.#data.revisiones[id] ?? 0) < max;
  }

  /** Records a re-review of this ticket. */
  noteRereview(id) {
    this.#data.revisiones[id] = (this.#data.revisiones[id] ?? 0) + 1;
  }

  markSeen(id, now = Date.now()) {
    this.#data.vistos[id] = new Date(now).toISOString();
    delete this.#data.intentos[id];
    const ids = Object.keys(this.#data.vistos);
    if (ids.length > MAX_SEEN) {
      for (const old of ids.sort((a, b) => this.#data.vistos[a].localeCompare(this.#data.vistos[b])).slice(0, ids.length - MAX_SEEN)) delete this.#data.vistos[old];
    }
  }

  /** Counts a failure; returns the accumulated attempts. */
  fail(id) {
    this.#data.intentos[id] = (this.#data.intentos[id] ?? 0) + 1;
    return this.#data.intentos[id];
  }

  /** Advances the cutoff mark (never backwards). */
  advance(iso) {
    if (iso && Date.parse(iso) > Date.parse(this.#data.desde)) this.#data.desde = new Date(iso).toISOString();
  }

  save() {
    if (!this.#path) return Promise.resolve();
    const snapshot = JSON.stringify(this.#data);
    const write = this.#queue.then(async () => {
      await mkdir(dirname(this.#path), { recursive: true });
      const tmp = `${this.#path}.tmp`;
      await writeFile(tmp, snapshot, 'utf8');
      await rename(tmp, this.#path);
    });
    this.#queue = write.catch(() => {});
    return write;
  }
}
