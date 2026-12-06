import { SlidingWindow } from './sliding_window.js';

/** Attempt limit per key (IP, e-mail) in a window. In memory; enough to slow down code guessing and floods. */
export class RateLimiter {
  #max;
  #windowMs;
  #now;
  #windows = new Map();

  constructor({ max = 10, windowMs = 10 * 60 * 1000, now = Date.now } = {}) {
    this.#max = max;
    this.#windowMs = windowMs;
    this.#now = now;
  }

  /** true if the key has already used up its attempts (does not count a new one). */
  blocked(key) {
    return this.#windows.get(key)?.full() ?? false;
  }

  /** true if the attempt is allowed (and counts it). */
  take(key) {
    let w = this.#windows.get(key);
    if (!w) this.#windows.set(key, (w = new SlidingWindow({ max: this.#max, windowMs: this.#windowMs, now: this.#now })));
    const ok = w.take();
    if (this.#windows.size > 1000) for (const [k, v] of this.#windows) if (v.idle()) this.#windows.delete(k);
    return ok;
  }
}
