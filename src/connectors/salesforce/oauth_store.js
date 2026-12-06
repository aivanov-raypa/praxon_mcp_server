/** PostgreSQL storage of the Salesforce OAuth connections (one per org and user) and of the short-lived authorization states. */
export class PgOAuthStore {
  #db;

  constructor(db) {
    this.#db = db;
  }

  async saveToken({ org, user, refreshEnc, instanceUrl }) {
    await this.#db.query(
      `insert into sf_oauth_tokens (org, user_id, refresh_enc, instance_url) values ($1,$2,$3,$4)
       on conflict (org, user_id) do update set refresh_enc = excluded.refresh_enc, instance_url = excluded.instance_url, created_at = now(), last_used_at = null`,
      [org, user, refreshEnc, instanceUrl],
    );
  }

  async getToken({ org, user }) {
    const { rows } = await this.#db.query('select refresh_enc, instance_url from sf_oauth_tokens where org=$1 and user_id=$2', [org, user]);
    return rows[0] ? { refreshEnc: rows[0].refresh_enc, instanceUrl: rows[0].instance_url } : null;
  }

  async touch({ org, user }) {
    await this.#db.query('update sf_oauth_tokens set last_used_at = now() where org=$1 and user_id=$2', [org, user]);
  }

  /** With `ifRefreshEnc` only that exact stored token is deleted (a newer one saved meanwhile is kept). */
  async deleteToken({ org, user }, { ifRefreshEnc } = {}) {
    const { rowCount } = ifRefreshEnc
      ? await this.#db.query('delete from sf_oauth_tokens where org=$1 and user_id=$2 and refresh_enc=$3', [org, user, ifRefreshEnc])
      : await this.#db.query('delete from sf_oauth_tokens where org=$1 and user_id=$2', [org, user]);
    return rowCount > 0;
  }

  /** Refresh token rotation: replaces the stored token only if it is still `expected`. */
  async replaceRefresh({ org, user, expected, refreshEnc }) {
    const { rowCount } = await this.#db.query('update sf_oauth_tokens set refresh_enc=$4 where org=$1 and user_id=$2 and refresh_enc=$3', [org, user, expected, refreshEnc]);
    return rowCount > 0;
  }

  async createState({ stateHash, org, user, verifierEnc, expiresAt }) {
    await this.#db.query('delete from sf_oauth_states where expires_at < now()');
    // At most 3 pending authorizations per user: older ones are dropped.
    await this.#db.query(
      `delete from sf_oauth_states where org=$1 and user_id=$2 and state_hash not in
         (select state_hash from sf_oauth_states where org=$1 and user_id=$2 order by expires_at desc limit 2)`,
      [org, user],
    );
    await this.#db.query('insert into sf_oauth_states (state_hash, org, user_id, verifier_enc, expires_at) values ($1,$2,$3,$4,$5)', [stateHash, org, user, verifierEnc, new Date(expiresAt)]);
  }

  /** Single use: the row is deleted as it is read. An expired one is not returned. */
  async consumeState(stateHash, now = Date.now()) {
    const { rows } = await this.#db.query('delete from sf_oauth_states where state_hash=$1 returning org, user_id, verifier_enc, expires_at', [stateHash]);
    const r = rows[0];
    if (!r || new Date(r.expires_at).getTime() < now) return null;
    return { org: r.org, user: r.user_id, verifierEnc: r.verifier_enc };
  }
}
