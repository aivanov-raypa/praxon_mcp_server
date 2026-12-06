import { SlidingWindow } from './sliding_window.js';

/**
 * Flood guard for one WebSocket connection: at most `max` text messages per `windowMs`.
 * Binary frames (dictation audio) are not counted. Past the limit the message is dropped; a connection that keeps
 * flooding (`strikes` times in a row) is closed. The limit is per connection; the model-call budget stays per user.
 */
export class MessageThrottle {
  #window;
  #strikes;
  #over = 0;

  constructor({ max = 60, windowMs = 10_000, strikes = 20, now = Date.now } = {}) {
    this.#window = new SlidingWindow({ max, windowMs, now });
    this.#strikes = strikes;
  }

  /** Consecutive messages over the limit (0 when the last one was accepted). */
  get excess() {
    return this.#over;
  }

  /** Returns 'ok', 'drop' (ignore this message) or 'close' (too many consecutive excesses). */
  check() {
    if (this.#window.take()) {
      this.#over = 0;
      return 'ok';
    }
    this.#over += 1;
    return this.#over >= this.#strikes ? 'close' : 'drop';
  }
}
