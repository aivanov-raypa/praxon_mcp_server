/**
 * Consumption panel: combines Praxon's own counters with what ElevenLabs, GitHub and Anthropic report.
 * External providers are queried at most every `cacheMs` (even with several phones watching) and each one
 * fails separately: if one doesn't respond, the panel shows the others.
 */
export class UsageService {
  #tracker;
  #providers;
  #cacheMs;
  #now;
  #cache = new Map();

  constructor({ tracker, providers = {}, cacheMs = 10 * 60_000, now = Date.now }) {
    this.#tracker = tracker;
    this.#providers = providers;
    this.#cacheMs = cacheMs;
    this.#now = now;
  }

  async #provider(name) {
    const fn = this.#providers[name];
    if (!fn) return { estado: 'sin_configurar', mensaje: 'No disponible.' };
    const hit = this.#cache.get(name);
    if (hit && this.#now() - hit.at < this.#cacheMs) return hit.value;
    const value = await fn().catch((err) => ({ estado: 'error', mensaje: err.message }));
    //  Errors are cached briefly so it retries soon without overloading the service.
    this.#cache.set(name, { at: value.estado === 'ok' ? this.#now() : this.#now() - this.#cacheMs + 30_000, value });
    return value;
  }

  async get({ refresh = false } = {}) {
    if (refresh) this.#cache.clear();
    const [elevenlabs, github, anthropic] = await Promise.all([this.#provider('elevenlabs'), this.#provider('github'), this.#provider('anthropic')]);
    return {
      generado: new Date(this.#now()).toISOString(),
      praxon: this.#tracker.summary(14),
      elevenlabs,
      github,
      anthropic,
    };
  }
}
