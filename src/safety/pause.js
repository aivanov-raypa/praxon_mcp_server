import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { rename, rm, writeFile } from 'node:fs/promises';

/**
 * Emergency switch ("pause mode"). While active, Praxon does NOTHING with side effects: no changes in MyRAYPA
 * (voice, confirmed or direct), no undo, no launching agents or requesting changes, no merging, no executing proposals, no
 * automatic reviews, no agent tracking. Conversation, queries and dismissing proposals keep working,
 * so you can ask what happened.
 *
 * The state is a file (PAUSE_PATH): exists = paused. It is checked on every decision, so it can also be activated while the server
 * is running from a terminal (`npm run pausa -- on`) even if the app does not respond, and it survives a restart.
 * It is only activated/deactivated from the Estado panel (whoever can approve) or from that terminal; never from the model.
 */
export class PauseSwitch {
  #path;
  #now;
  #audit;

  constructor(path, { audit = null, now = Date.now } = {}) {
    this.#path = path;
    this.#audit = audit;
    this.#now = now;
  }

  /** If there is no path (tests) it stays in memory. */
  #mem = null;

  get active() {
    if (!this.#path) return this.#mem !== null;
    return existsSync(this.#path);
  }

  /** { desde, por, motivo } or null. An unreadable file counts as active pause (fails closed). */
  info() {
    if (!this.active) return null;
    if (!this.#path) return this.#mem;
    try {
      const d = JSON.parse(readFileSync(this.#path, 'utf8'));
      return { desde: d.desde ?? null, por: d.por ?? null, motivo: d.motivo ?? null };
    } catch {
      return { desde: null, por: null, motivo: null };
    }
  }

  /** Message for the user (and the model) when something is blocked. */
  message() {
    const i = this.info();
    const motivo = i?.motivo ? ` (${i.motivo})` : '';
    return `Praxon está en pausa${motivo}. No se hace ningún cambio hasta que se reanude desde Estado en la app o con «npm run pausa -- off» en el servidor.`;
  }

  async engage({ user = 'desconocido', motivo = null } = {}) {
    const dato = { desde: new Date(this.#now()).toISOString(), por: user, motivo: motivo ? String(motivo).slice(0, 200) : null };
    if (!this.#path) this.#mem = dato;
    else {
      mkdirSync(dirname(this.#path), { recursive: true });
      const tmp = `${this.#path}.tmp`;
      await writeFile(tmp, JSON.stringify(dato), { mode: 0o600 });
      await rename(tmp, this.#path);
    }
    await this.#audit?.record({ event: 'pause_on', user, motivo: dato.motivo }).catch(() => {});
    return dato;
  }

  async release({ user = 'desconocido' } = {}) {
    if (!this.#path) this.#mem = null;
    else await rm(this.#path, { force: true });
    await this.#audit?.record({ event: 'pause_off', user }).catch(() => {});
  }
}

export class PausedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PausedError';
  }
}
