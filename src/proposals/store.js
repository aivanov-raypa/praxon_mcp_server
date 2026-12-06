import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const MAX_BRIEFINGS = 30;

/**
 * Assistant reviews and their proposals. Each review ("briefing") carries a summary and a list of prepared
 * actions that have NOT been executed: the user approves or dismisses them one by one.
 * Stored in a JSON file (if there is a path) so they survive a server restart.
 *
 * Action states: pendiente | ejecutada | descartada | fallida | obsoleta | caducada
 */
export class ProposalStore {
  #path;
  #items = [];
  #queue = Promise.resolve();

  constructor(path = null) {
    this.#path = path;
    if (path) {
      try {
        const data = JSON.parse(readFileSync(path, 'utf8'));
        if (Array.isArray(data)) this.#items = data;
      } catch {
        /*  no file yet, or unreadable: start from scratch */
      }
    }
  }

  /** Most recent first. */
  list() {
    return this.#items;
  }

  get(id) {
    return this.#items.find((b) => b.id === id);
  }

  async add(briefing) {
    this.#items.unshift(briefing);
    this.#items.length = Math.min(this.#items.length, MAX_BRIEFINGS);
    await this.save();
  }

  /** Pending actions from all reviews, with their review. */
  pending() {
    return this.#items.flatMap((b) => b.acciones.filter((a) => a.estado === 'pendiente').map((a) => ({ briefing: b, action: a })));
  }

  save() {
    if (!this.#path) return Promise.resolve();
    const snapshot = JSON.stringify(this.#items);
    const write = this.#queue.then(async () => {
      await mkdir(dirname(this.#path), { recursive: true });
      const tmp = `${this.#path}.tmp`;
      await writeFile(tmp, snapshot, 'utf8');
      await rename(tmp, this.#path); //  atomic write: a half-written file is never left behind
    });
    this.#queue = write.catch(() => {});
    return write;
  }
}
