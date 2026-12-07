import { randomBytes } from 'node:crypto';
import { HttpError } from '../http/helpers.js';

/**
 * One-time tickets so that a signed-in administrator can open the assistant's WebSocket from the console.
 * The browser cannot set headers on a WebSocket and the session cookie is scoped to /admin, so the console asks for a ticket
 * (POST /admin/api/ws-ticket, protected by session + CSRF) and sends it as the second subprotocol (`admin.<ticket>`), never in the URL.
 * In memory on purpose: a ticket lives seconds and a restart simply makes the console ask for another one.
 */
const PREFIX = 'admin.';
const MAX_PENDING = 200;
const MAX_PENDING_PER_ADMIN = 5;

export class WsTickets {
  #tickets = new Map();
  #ttlMs;
  #now;

  constructor({ ttlSeconds = 30, now = Date.now } = {}) {
    this.#ttlMs = ttlSeconds * 1000;
    this.#now = now;
  }

  /** Returns a new ticket bound to the administrator and to the console session that asked for it (`token`, kept only in memory). */
  issue(email, { token = null, sessionExpiresAt = null } = {}) {
    this.#sweep();
    const mine = [...this.#tickets.values()].filter((t) => t.email === email).length;
    if (this.#tickets.size >= MAX_PENDING || mine >= MAX_PENDING_PER_ADMIN) throw new HttpError(429, 'Demasiados intentos de abrir el chat seguidos. Espera unos segundos.');
    const ticket = PREFIX + randomBytes(24).toString('base64url');
    this.#tickets.set(ticket, { email, token, sessionExpiresAt, expires: this.#now() + this.#ttlMs });
    return ticket;
  }

  /** Spends the ticket: valid once, before it expires. Returns {email, token, sessionExpiresAt} or null. */
  consume(ticket) {
    if (typeof ticket !== 'string' || !ticket.startsWith(PREFIX)) return null;
    const entry = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    return entry && entry.expires > this.#now() ? { email: entry.email, token: entry.token, sessionExpiresAt: entry.sessionExpiresAt } : null;
  }

  #sweep() {
    const now = this.#now();
    for (const [ticket, entry] of this.#tickets) if (entry.expires <= now) this.#tickets.delete(ticket);
  }
}

export const isAdminTicket = (value) => typeof value === 'string' && value.startsWith(PREFIX);
