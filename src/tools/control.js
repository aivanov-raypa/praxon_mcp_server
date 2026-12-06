import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Tools disabled from the app (Herramientas panel). It only serves to RESTRICT: a disabled tool
 * stops being offered to the model and from being executed (also pending proposals and confirmations). Re-enabling it
 * only recovers what was already registered; none can be created nor have its risk raised.
 * Persistent in a JSON so that a restart does not re-enable what was switched off.
 */
export class ToolControl {
  #path;
  #off = new Set();
  #queue = Promise.resolve();

  constructor(path = null) {
    this.#path = path;
    if (path) {
      try {
        const d = JSON.parse(readFileSync(path, 'utf8'));
        if (Array.isArray(d)) this.#off = new Set(d.filter((x) => typeof x === 'string'));
      } catch {
        /* first time or unreadable: everything active */
      }
    }
  }

  isDisabled(name) {
    return this.#off.has(name);
  }

  list() {
    return [...this.#off];
  }

  async set(name, enabled) {
    if (enabled) this.#off.delete(name);
    else this.#off.add(name);
    if (!this.#path) return;
    const write = this.#queue.then(async () => {
      await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
      const tmp = `${this.#path}.tmp`;
      await writeFile(tmp, JSON.stringify([...this.#off]), { mode: 0o600 });
      await rename(tmp, this.#path);
    });
    this.#queue = write.catch(() => {});
    await write;
  }
}
