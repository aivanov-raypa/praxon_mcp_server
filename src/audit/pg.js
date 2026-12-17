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

  async tail({ limit = 50, event, texto, desde, org, user, tools } = {}) {
    const where = [];
    const args = [];
    if (event) where.push(`event = $${args.push(event)}`);
    if (org) where.push(`org = $${args.push(org)}`);
    if (user) where.push(`user_id = $${args.push(user)}`);
    if (Array.isArray(tools)) where.push(`tool = any($${args.push(tools.map(String))}::text[])`);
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

  /**
   * Per-tool traffic of the `tool_call` events since `desde` (ms since the epoch): same shape as aggregateToolStats() in log.js,
   * computed by the database so that a month of audit does not travel to the application.
   */
  async toolStats({ desde = 0, bucketMs = 3_600_000 } = {}) {
    const from = new Date(Math.max(0, Number(desde) || 0)).toISOString();
    const slice = Math.max(1000, Math.floor(Number(bucketMs)) || 3_600_000);
    const num = "case when payload->>'durationMs' ~ '^[0-9]+(\\.[0-9]+)?$' then (payload->>'durationMs')::numeric end";
    const [totals, series] = await Promise.all([
      this.#db.query(
        `select tool, count(*) as calls,
                count(*) filter (where payload->>'ok' = 'false') as errors,
                count(*) filter (where payload->>'risk' = 'write') as writes,
                coalesce(sum(${num}), 0) as total_ms, count(${num}) as timed,
                count(distinct user_id) as users, max(ts) as last
           from audit_events where event = 'tool_call' and tool is not null and ts >= $1 group by tool`,
        [from],
      ),
      this.#db.query(
        `select tool, (floor(extract(epoch from ts) * 1000 / $2::numeric) * $2::numeric)::bigint as t, count(*) as calls,
                count(*) filter (where payload->>'ok' = 'false') as errors
           from audit_events where event = 'tool_call' and tool is not null and ts >= $1 group by tool, t order by t`,
        [from, slice],
      ),
    ]);
    const buckets = new Map();
    for (const r of series.rows) (buckets.get(r.tool) ?? buckets.set(r.tool, []).get(r.tool)).push({ t: Number(r.t), calls: Number(r.calls), errors: Number(r.errors) });
    return totals.rows.map((r) => ({
      tool: r.tool,
      calls: Number(r.calls),
      errors: Number(r.errors),
      writes: Number(r.writes),
      totalMs: Number(r.total_ms),
      timed: Number(r.timed),
      users: Number(r.users),
      last: r.last ? new Date(r.last).toISOString() : null,
      buckets: buckets.get(r.tool) ?? [],
    }));
  }

  /** Retention: deletes anything older than `days` days (0 = keep everything). Returns how many events it deleted. */
  async prune(days) {
    if (!days) return 0;
    const { rows } = await this.#db.query('select praxon_prune_audit($1::int) as n', [days]);
    return Number(rows[0]?.n ?? 0);
  }
}
