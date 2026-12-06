/**
 * Dead man's switch: while Praxon is healthy it pings an external URL every few minutes (healthchecks.io, UptimeRobot heartbeat, ...).
 * When the pings stop (server down, host lost, database failing, process stuck) the external service sends the alert,
 * which Praxon itself could not. A failing health check means no ping, on purpose.
 */
export class Heartbeat {
  #url;
  #check;
  #fetch;
  #intervalMs;
  #timer = null;

  constructor({ url, check = async () => {}, intervalMinutes = 1, fetchImpl = fetch } = {}) {
    this.#url = url;
    this.#check = check;
    this.#fetch = fetchImpl;
    this.#intervalMs = intervalMinutes * 60_000;
  }

  /** One round: ping only if the health check passes. Returns true if it pinged. Never throws. */
  async beat() {
    try {
      await this.#check();
      const res = await this.#fetch(this.#url, { method: 'GET', signal: AbortSignal.timeout(10_000) });
      return res.ok;
    } catch (err) {
      console.error('[latido] no enviado:', err.message);
      return false;
    }
  }

  start() {
    if (!this.#url || this.#timer) return;
    this.beat();
    this.#timer = setInterval(() => this.beat(), this.#intervalMs);
    this.#timer.unref();
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = null;
  }
}
