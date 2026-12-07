import { RateLimiter } from '../server/rate_limiter.js';
import { randomInt } from 'node:crypto';
import { MIN_PASSWORD_LENGTH, decrypt, encrypt, hashPassword, hmac, randomToken, safeEqual, sha256, verifyPassword } from '../security/crypto.js';
import { generateSecret, otpauthUri, verifyTotp } from './totp.js';

/** Generic message for every login failure: it never reveals which factor failed or whether the account exists. */
export const LOGIN_FAILED = 'Credenciales no válidas.';
export class AdminAuthError extends Error {
  constructor(message = LOGIN_FAILED, status = 401) {
    super(message);
    this.status = status;
  }
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;

/**
 * Administrator access: password (scrypt) + TOTP. Sessions are opaque random tokens (only their SHA-256 is stored),
 * with an absolute and an idle expiry, and a CSRF token tied to the session.
 */
export class AdminAuth {
  #store;
  #audit;
  #key;
  #now;
  #cfg;
  #ipLimiter;
  #dummyHash;
  #mailer;
  #mailLimiter;

  constructor({ store, audit, encryptionKey, mailer = null, secondFactor = 'totp', now = Date.now, sessionMinutes = 60, idleMinutes = 15, maxFailures = 5, lockSeconds = 900, ipMax = 20, ipWindowMs = 10 * 60_000 }) {
    if (!/^[0-9a-f]{64}$/i.test(encryptionKey ?? '')) throw new Error('ADMIN_ENCRYPTION_KEY must be 64 hexadecimal characters');
    this.#mailer = mailer;
    this.#store = store;
    this.#audit = audit;
    this.#key = encryptionKey;
    this.#now = now;
    this.#mailLimiter = new RateLimiter({ max: 5, windowMs: 60 * 60_000, now });
    this.#cfg = { secondFactor, challengeMs: 5 * 60_000, maxCodeAttempts: 5, sessionMs: sessionMinutes * 60_000, idleMs: idleMinutes * 60_000, maxFailures, lockSeconds };
    this.#ipLimiter = new RateLimiter({ max: ipMax, windowMs: ipWindowMs, now });
    // Verified against when the account does not exist, so that the response time does not reveal it.
    this.#dummyHash = hashPassword(randomToken(16));
  }

  get secondFactor() {
    return this.#cfg.secondFactor;
  }

  /** Creates an administrator (used by the CLI). Returns the TOTP secret and URI to enrol it in the authenticator app. */
  async createAdmin({ email, password, by = null }) {
    const normalized = String(email ?? '').trim().toLowerCase();
    if (!EMAIL.test(normalized)) throw new Error('invalid email');
    if (String(password ?? '').length < MIN_PASSWORD_LENGTH) throw new Error(`the password needs at least ${MIN_PASSWORD_LENGTH} characters`);
    const totp = this.#cfg.secondFactor === 'totp';
    const secret = totp ? generateSecret() : null;
    const id = await this.#store.create({ email: normalized, passwordHash: await hashPassword(password), totpSecretEnc: totp ? encrypt(secret, this.#key, normalized) : null });
    await this.#audit.record({ event: 'admin_created', admin: normalized, ...(by && { by }) });
    return { id, email: normalized, ...(totp && { secret, otpauth: otpauthUri({ email: normalized, secret }) }) };
  }

  /**
   * The signed-in administrator changes their own password. The current one is checked first, and a wrong one counts as a failed
   * attempt (so a stolen session cannot be used to guess it). Other sessions of that administrator are closed.
   */
  async changePassword({ email, current, next, keepToken = null }) {
    const admin = await this.#store.getByEmail(String(email ?? '').trim().toLowerCase());
    if (!admin) throw new AdminAuthError('La contraseña actual no es correcta.', 400);
    if (admin.locked_until && new Date(admin.locked_until).getTime() > this.#now()) throw new AdminAuthError('La cuenta está bloqueada unos minutos.', 429);
    if (!(await verifyPassword(String(current ?? ''), admin.password_hash))) {
      await this.#store.registerFailure(admin.id, this.#cfg.maxFailures, this.#cfg.lockSeconds, this.#now());
      await this.#audit.record({ event: 'admin_login_failed', admin: admin.email, reason: 'invalid password (change)' });
      throw new AdminAuthError('La contraseña actual no es correcta.', 400);
    }
    if (String(next ?? '').length < MIN_PASSWORD_LENGTH) throw new AdminAuthError(`La contraseña nueva necesita al menos ${MIN_PASSWORD_LENGTH} caracteres.`, 400);
    await this.#store.setPassword(admin.email, await hashPassword(next));
    await this.#store.deleteSessionsExcept(admin.id, keepToken ? sha256(keepToken) : null);
    await this.#audit.record({ event: 'admin_password_changed', admin: admin.email });
  }

  /** Returns { token, csrf, expiresAt, email }. Any failure throws AdminAuthError with the same message. */
  async login({ email, password, code, ip = '?' }) {
    if (this.#ipLimiter.blocked(ip)) throw new AdminAuthError('Demasiados intentos. Espera unos minutos.', 429);
    const admin = await this.#store.getByEmail(String(email ?? '').trim().toLowerCase());
    const locked = admin?.locked_until && new Date(admin.locked_until).getTime() > this.#now();
    // Both factors are always checked, whatever the first result, to keep the work constant.
    const passwordOk = await verifyPassword(String(password ?? ''), admin?.password_hash ?? (await this.#dummyHash));
    let step = null;
    if (admin) {
      try {
        step = verifyTotp(decrypt(admin.totp_secret_enc, this.#key, admin.email), String(code ?? '').replace(/\s/g, ''), this.#now());
      } catch {
        step = null;
      }
    }
    const fail = async (reason) => {
      this.#ipLimiter.take(ip);
      if (admin && !locked) await this.#store.registerFailure(admin.id, this.#cfg.maxFailures, this.#cfg.lockSeconds, this.#now());
      await this.#audit.record({ event: 'admin_login_failed', admin: admin?.email ?? null, reason, remote: ip });
      throw new AdminAuthError();
    };
    if (!admin) return fail('unknown account');
    if (locked) return fail('account locked');
    if (!passwordOk || step === null) return fail(passwordOk ? 'invalid code' : 'invalid password');
    if (!(await this.#store.claimTotpStep(admin.id, step))) return fail('code already used');

    return this.#openSession(admin, ip);
  }

  async #openSession(admin, ip) {
    await this.#store.registerSuccess(admin.id);
    const token = randomToken(32);
    const csrf = randomToken(24);
    const expiresAt = this.#now() + this.#cfg.sessionMs;
    await this.#store.createSession({ adminId: admin.id, tokenHash: sha256(token), csrf, expiresAt, now: this.#now() });
    await this.#audit.record({ event: 'admin_login', admin: admin.email, remote: ip });
    return { token, csrf, expiresAt, ttlSeconds: Math.floor(this.#cfg.sessionMs / 1000), email: admin.email };
  }

  /**
   * Email mode, step 1: checks the password and, if it is right, emails a 6-digit code (single use, 5 minutes, 5 attempts).
   * ALWAYS returns { challenge } and never waits for the email, so neither the response nor its timing reveals whether
   * the account exists, the password was right or the account is locked.
   */
  async startLogin({ email, password, ip = '?' }) {
    if (!this.#mailer) throw new Error('ADMIN_2FA=email needs the SMTP configuration');
    if (this.#ipLimiter.blocked(ip)) throw new AdminAuthError('Demasiados intentos. Espera unos minutos.', 429);
    const admin = await this.#store.getByEmail(String(email ?? '').trim().toLowerCase());
    const locked = admin?.locked_until && new Date(admin.locked_until).getTime() > this.#now();
    const passwordOk = await verifyPassword(String(password ?? ''), admin?.password_hash ?? (await this.#dummyHash));
    const challenge = randomToken(24);
    if (!admin || locked || !passwordOk) {
      this.#ipLimiter.take(ip);
      if (admin && !locked) await this.#store.registerFailure(admin.id, this.#cfg.maxFailures, this.#cfg.lockSeconds, this.#now());
      await this.#audit.record({ event: 'admin_login_failed', admin: admin?.email ?? null, reason: !admin ? 'unknown account' : locked ? 'account locked' : 'invalid password', remote: ip });
      return { challenge };
    }
    if (!this.#mailLimiter.take(admin.id)) {
      await this.#audit.record({ event: 'admin_login_failed', admin: admin.email, reason: 'too many codes requested', remote: ip });
      return { challenge };
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const now = this.#now();
    await this.#store.createChallenge({ id: challenge, adminId: admin.id, codeHash: hmac(this.#key, `${challenge}:${code}`), now, expiresAt: now + this.#cfg.challengeMs });
    this.#mailer
      .send({ to: admin.email, subject: 'Tu código de acceso a Praxon', text: `Tu código de acceso a la consola de Praxon es ${code}.\n\nCaduca en 5 minutos y solo sirve una vez. Si no has sido tú, ignora este correo y cambia tu contraseña.` })
      .then(() => this.#audit.record({ event: 'admin_code_sent', admin: admin.email, remote: ip }))
      .catch((err) => this.#audit.record({ event: 'admin_code_failed', admin: admin.email, error: String(err.message).slice(0, 200) }).catch(() => {}));
    return { challenge };
  }

  /** Email mode, step 2: the code that arrived by email. Any failure throws AdminAuthError with the generic message. */
  async finishLogin({ challenge, code, ip = '?' }) {
    if (this.#ipLimiter.blocked(ip)) throw new AdminAuthError('Demasiados intentos. Espera unos minutos.', 429);
    const id = String(challenge ?? '').slice(0, 64);
    const ch = await this.#store.getChallenge(id);
    const admin = ch ? await this.#store.getById(ch.admin_id) : null;
    const clean = String(code ?? '').replace(/\s/g, '');
    const matches = /^\d{6}$/.test(clean) && safeEqual(hmac(this.#key, `${id}:${clean}`), ch?.code_hash ?? '0');
    const locked = admin?.locked_until && new Date(admin.locked_until).getTime() > this.#now();
    const live = ch && new Date(ch.expires_at).getTime() > this.#now() && ch.attempts < this.#cfg.maxCodeAttempts;
    const fail = async (reason) => {
      this.#ipLimiter.take(ip);
      if (ch) {
        const attempts = await this.#store.addChallengeAttempt(id);
        if (attempts >= this.#cfg.maxCodeAttempts) await this.#store.deleteChallenge(id);
      }
      if (admin && !locked) await this.#store.registerFailure(admin.id, this.#cfg.maxFailures, this.#cfg.lockSeconds, this.#now());
      await this.#audit.record({ event: 'admin_login_failed', admin: admin?.email ?? null, reason, remote: ip });
      throw new AdminAuthError();
    };
    if (!admin || !live) return fail('invalid or expired challenge');
    if (locked) return fail('account locked');
    if (!matches) return fail('invalid code');
    if (!(await this.#store.deleteChallenge(id))) return fail('code already used');
    return this.#openSession(admin, ip);
  }

  /** Valid session -> { adminId, email, csrf } (and renews the idle timer). Otherwise null. */
  async session(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const hash = sha256(token);
    const s = await this.#store.getSession(hash);
    if (!s) return null;
    const now = this.#now();
    if (new Date(s.expires_at).getTime() <= now || now - new Date(s.last_seen).getTime() > this.#cfg.idleMs) {
      await this.#store.deleteSession(hash);
      return null;
    }
    await this.#store.touchSession(hash, now);
    return { adminId: s.admin_id, email: s.email, csrf: s.csrf, expiresAt: new Date(s.expires_at).getTime() };
  }

  /** Is this session still valid? Unlike session() it neither renews nor deletes it: used to keep or close the chat's WebSockets. */
  async sessionAlive(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return false;
    const s = await this.#store.getSession(sha256(token));
    if (!s) return false;
    const now = this.#now();
    return new Date(s.expires_at).getTime() > now && now - new Date(s.last_seen).getTime() <= this.#cfg.idleMs;
  }

  /** CSRF check for state-changing requests. */
  csrfOk(session, header) {
    return Boolean(session) && typeof header === 'string' && safeEqual(session.csrf, header);
  }

  async logout(token, session) {
    await this.#store.deleteSession(sha256(token));
    await this.#audit.record({ event: 'admin_logout', admin: session?.email ?? null });
  }
}
