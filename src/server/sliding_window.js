/** Events inside the last `windowMs`: the one building block of every rate limit in the server. */
export class SlidingWindow {
  #max;
  #windowMs;
  #now;
  #stamps = [];

  constructor({ max, windowMs, now = Date.now }) {
    this.#max = max;
    this.#windowMs = windowMs;
    this.#now = now;
  }

  #trim() {
    const t = this.#now();
    while (this.#stamps.length && t - this.#stamps[0] >= this.#windowMs) this.#stamps.shift();
    return t;
  }

  /** true if the window is full (does not count anything). */
  full() {
    this.#trim();
    return this.#stamps.length >= this.#max;
  }

  /** Counts one event if there is room. Returns false (and counts nothing) when the window is full. */
  take() {
    const t = this.#trim();
    if (this.#stamps.length >= this.#max) return false;
    this.#stamps.push(t);
    return true;
  }

  /** true when there is nothing left inside the window (the owner can be forgotten). */
  idle() {
    this.#trim();
    return this.#stamps.length === 0;
  }
}
