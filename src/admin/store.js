/** Administrator accounts and sessions in PostgreSQL. Only hashes of session tokens are stored. */
export class PgAdminStore {
  #db;

  constructor(db) {
    this.#db = db;
  }

  async count() {
    const { rows } = await this.#db.query('select count(*)::int as n from admins');
    return rows[0].n;
  }

  async list() {
    const { rows } = await this.#db.query('select id, email, created_at, failed_count, locked_until from admins order by id');
    return rows;
  }

  /** Throws if there are already 10 administrators (enforced by a trigger, safe under concurrency). */
  async create({ email, passwordHash, totpSecretEnc }) {
    const { rows } = await this.#db.query('insert into admins (email, password_hash, totp_secret_enc) values ($1,$2,$3) returning id', [email, passwordHash, totpSecretEnc]);
    return rows[0].id;
  }

  async getById(id) {
    const { rows } = await this.#db.query('select * from admins where id = $1', [id]);
    return rows[0] ?? null;
  }

  async getByEmail(email) {
    const { rows } = await this.#db.query('select * from admins where email = $1', [email]);
    return rows[0] ?? null;
  }

  async remove(email) {
    const { rows } = await this.#db.query('delete from admins where email = $1 returning id', [email]);
    return rows.length;
  }

  /** Removes an administrator unless it is the last one, in a single statement (two concurrent removals cannot leave none). Returns 'removed' | 'last' | 'missing'. */
  async removeKeepingOne(email) {
    const { rowCount } = await this.#db.query('delete from admins where email = $1 and (select count(*) from admins) > 1', [email]);
    if (rowCount) return 'removed';
    return (await this.getByEmail(email)) ? 'last' : 'missing';
  }

  async setPassword(email, passwordHash) {
    await this.#db.query('update admins set password_hash=$2, failed_count=0, locked_until=null where email=$1', [email, passwordHash]);
  }

  async unlock(email) {
    await this.#db.query('update admins set failed_count=0, locked_until=null where email=$1', [email]);
  }

  /** Records a failed attempt and locks the account after `maxFailures`. */
  async registerFailure(id, maxFailures, lockSeconds, now) {
    const at = new Date(now).toISOString();
    // A lock that has already expired restarts the count, so one stray attempt cannot re-lock the account.
    await this.#db.query(
      `with c as (
         select case when locked_until is not null and locked_until <= $4::timestamptz then 1 else failed_count + 1 end as n from admins where id = $1
       )
       update admins set failed_count = c.n,
         locked_until = case when c.n >= $2 then $4::timestamptz + make_interval(secs => $3::int) else null end
       from c where admins.id = $1`,
      [id, maxFailures, lockSeconds, at],
    );
  }

  async registerSuccess(id) {
    await this.#db.query('update admins set failed_count=0, locked_until=null where id=$1', [id]);
  }

  /** Atomically claims a TOTP step. False if that step (or a later one) was already used: replay protection. */
  async claimTotpStep(id, step) {
    const { rows } = await this.#db.query('update admins set last_totp_step=$2 where id=$1 and last_totp_step < $2 returning id', [id, step]);
    return rows.length === 1;
  }

  /** Times are epoch milliseconds from the application's clock (not the database's), so that expiry is testable and consistent. */
  /** One pending email challenge per administrator: a new one replaces the previous. Times are application-clock milliseconds. */
  async createChallenge({ id, adminId, codeHash, now, expiresAt }) {
    await this.#db.query('delete from admin_challenges where admin_id = $1 or expires_at < $2', [adminId, new Date(now).toISOString()]);
    await this.#db.query('insert into admin_challenges (id, admin_id, code_hash, created_at, expires_at) values ($1,$2,$3,$4,$5)', [id, adminId, codeHash, new Date(now).toISOString(), new Date(expiresAt).toISOString()]);
  }

  async getChallenge(id) {
    const { rows } = await this.#db.query('select * from admin_challenges where id = $1', [id]);
    return rows[0] ?? null;
  }

  /** Counts a wrong code and returns the attempts so far (atomic). */
  async addChallengeAttempt(id) {
    const { rows } = await this.#db.query('update admin_challenges set attempts = attempts + 1 where id = $1 returning attempts', [id]);
    return rows[0]?.attempts ?? 0;
  }

  async deleteChallenge(id) {
    const { rows } = await this.#db.query('delete from admin_challenges where id = $1 returning id', [id]);
    return rows.length === 1; // true only for whoever deleted it: the code is single-use even with parallel requests
  }

  async createSession({ adminId, tokenHash, csrf, expiresAt, now }) {
    await this.#db.query('delete from admin_sessions where expires_at < $1', [new Date(now).toISOString()]);
    await this.#db.query('insert into admin_sessions (token_hash, admin_id, csrf, last_seen, expires_at) values ($1,$2,$3,$4,$5)', [tokenHash, adminId, csrf, new Date(now).toISOString(), new Date(expiresAt).toISOString()]);
  }

  async getSession(tokenHash) {
    const { rows } = await this.#db.query(
      `select s.token_hash, s.csrf, s.last_seen, s.expires_at, a.id as admin_id, a.email
       from admin_sessions s join admins a on a.id = s.admin_id where s.token_hash = $1`,
      [tokenHash],
    );
    return rows[0] ?? null;
  }

  async touchSession(tokenHash, now) {
    await this.#db.query('update admin_sessions set last_seen = $2 where token_hash = $1', [tokenHash, new Date(now).toISOString()]);
  }

  async deleteSession(tokenHash) {
    await this.#db.query('delete from admin_sessions where token_hash = $1', [tokenHash]);
  }

  /** Closes every session of an administrator except the one with this token hash (the one that is changing the password). */
  async deleteSessionsExcept(adminId, tokenHash) {
    await this.#db.query('delete from admin_sessions where admin_id = $1 and token_hash <> coalesce($2, $3)', [adminId, tokenHash, '']);
  }

  async deleteSessionsOf(adminId) {
    await this.#db.query('delete from admin_sessions where admin_id = $1', [adminId]);
  }
}
