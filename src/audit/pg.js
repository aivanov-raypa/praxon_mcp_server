import { filterEvents, minimizeEvent } from './log.js';
import { cleanText, safeJson } from '../db/json.js';

/**
 * PostgreSQL audit (append-only). Same interface as JsonlAudit: record() throws if it cannot write
 * (the orchestrator does not execute writes without audit), tail() and prune().
 * The org/user_id/session_id/tool columns are extracted from the event so it can be queried; the full event goes in payload.
 */
export class PgAudit {
  #db;
  #textMax;

  constructor(db, { textMax = 200 } = {}) {
    this.#db = db;
    this.#textMax = textMax;
  }

  async record(event) {
    const e = minimizeEvent(event, this.#textMax);
    const { event: type, org = null, user = null, sessionId = null, tool = null, ...rest } = e;
    await this.#db.query(
      'insert into audit_events (event, org, user_id, session_id, tool, payload) values ($1,$2,$3,$4,$5,$6::jsonb)',
      [cleanText(String(type)), org, user, sessionId, tool, safeJson({ ...rest, ...(org && { org }), ...(user && { user }), ...(sessionId && { sessionId }), ...(tool && { tool }) })],
    );
  }

  async tail({ limit = 50, event, texto, desde, org, user } = {}) {
    const where = [];
    const args = [];
    if (event) where.push(`event = $${args.push(event)}`);
    if (org) where.push(`org = $${args.push(org)}`);
    if (user) where.push(`user_id = $${args.push(user)}`);
    if (desde && !Number.isNaN(Date.parse(desde))) where.push(`ts >= $${args.push(new Date(desde).toISOString())}`);
    // With a text filter more rows are fetched and filtered the same way as in the JSONL.
    const cap = texto ? Math.max(limit * 20, 1000) : limit;
    const { rows } = await this.#db.query(
      `select ts, event, payload from audit_events ${where.length ? `where ${where.join(' and ')}` : ''} order by id desc limit $${args.length + 1}`,
      [...args, Math.max(1, Number(cap) | 0)],
    );
    const events = rows
      .reverse()
      .map((r) => ({ ts: new Date(r.ts).toISOString(), event: r.event, ...(typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) }));
    return filterEvents(events, { limit, texto });
  }

  /** Retention: deletes anything older than `days` days (0 = keep everything). Returns how many events it deleted. */
  async prune(days) {
    if (!days) return 0;
    const { rows } = await this.#db.query('select praxon_prune_audit($1::int) as n', [days]);
    return Number(rows[0]?.n ?? 0);
  }
}
