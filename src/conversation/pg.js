/**
 * Persistent per-user conversation in PostgreSQL. The key is (org, user, sessionId): nobody reads another's.
 * Only the model history is stored; the action pending confirmation never survives a connection.
 */
import { safeJson } from '../db/json.js';

const MAX_ROW_CHARS = 250_000;

export class PgConversationStore {
  #db;
  #max;

  constructor(db, { maxMessages = 40 } = {}) {
    this.#db = db;
    this.#max = maxMessages;
  }

  async load({ org, user, sessionId }) {
    const { rows } = await this.#db.query('select history from conversations where org=$1 and user_id=$2 and session_id=$3', [org, user, sessionId]);
    if (!rows.length) return [];
    const h = typeof rows[0].history === 'string' ? JSON.parse(rows[0].history) : rows[0].history;
    return Array.isArray(h) ? h : [];
  }

  async save({ org, user, sessionId }, history) {
    let trimmed = history.slice(-Math.max(this.#max, 4) * 2);
    // Row size cap: the oldest messages are removed.
    while (trimmed.length > 1 && JSON.stringify(trimmed).length > MAX_ROW_CHARS) trimmed = trimmed.slice(1);
    // Never start at an orphaned tool_result or an assistant message: the first must be user text.
    while (trimmed.length && !(trimmed[0].role === 'user' && (typeof trimmed[0].content === 'string' || trimmed[0].content.every((b) => b.type === 'text')))) trimmed = trimmed.slice(1);
    if (!trimmed.length) return; // nothing to save: no empty rows are created
    await this.#db.query(
      `insert into conversations (org, user_id, session_id, history, updated_at) values ($1,$2,$3,$4::jsonb, now())
       on conflict (org, user_id, session_id) do update set history = excluded.history, updated_at = now()`,
      [org, user, sessionId, safeJson(trimmed)],
    );
  }

  /** Forgets a user's conversations (right to erasure). Returns how many it deleted. */
  async forget({ org, user }) {
    const { rows } = await this.#db.query('delete from conversations where org=$1 and user_id=$2 returning session_id', [org, user]);
    return rows.length;
  }

  /** Retention: deletes conversations with no activity in `days` days (0 = keep everything). */
  async prune(days) {
    if (!days) return 0;
    const { rows } = await this.#db.query('delete from conversations where updated_at < now() - make_interval(days => $1::int) returning session_id', [days]);
    return rows.length;
  }
}
