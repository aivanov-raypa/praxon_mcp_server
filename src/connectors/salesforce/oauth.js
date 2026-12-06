import { createHash } from 'node:crypto';
import { decrypt, encrypt, randomToken, sha256 } from '../../security/crypto.js';
import { INSTANCE_HOST, sameSfId, safeOrigin } from '../../lib/salesforce.js';
import { SalesforceError } from './errors.js';

/**
 * Salesforce OAuth (authorization code + PKCE), one connection per Salesforce user. Praxon then calls Salesforce as that person,
 * so the user's own profile, permission sets and sharing apply. The refresh token is stored encrypted and bound to org:user;
 * access tokens live only in memory. A token whose identity is not the one that started the flow is refused and revoked.
 */
const STATE_MINUTES = 10;
const ACCESS_SKEW_MS = 60_000;
const ACCESS_DEFAULT_MS = 25 * 60_000; // Salesforce does not say when it expires: a conservative lifetime; a 401 forces a refresh anyway

export class OAuthError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'OAuthError';
    this.reason = reason;
  }
}

const aadOf = (actor) => `${actor.org}:${actor.user}`;

export class SalesforceOAuth {
  #cfg;
  #store;
  #key;
  #fetch;
  #now;
  #cache = new Map(); // org:user -> { token, instanceUrl, until }
  #inflight = new Map();
  #generation = new Map(); // org:user -> counter, bumped by connect/disconnect so an in-flight refresh cannot undo them

  /** cfg: { clientId, clientSecret, redirectUri, loginUrl, scope }. key: 64 hex characters, only for these tokens. */
  constructor({ cfg, store, encryptionKey, fetchImpl = fetch, now = Date.now }) {
    this.#cfg = { scope: 'api refresh_token', ...cfg };
    this.#store = store;
    this.#key = encryptionKey;
    this.#fetch = fetchImpl;
    this.#now = now;
  }

  /** URL to send the user to. Only the (hashed) state and the encrypted PKCE verifier are kept. */
  async startUrl(actor) {
    const verifier = randomToken(48);
    const state = randomToken(32);
    const stateHash = sha256(state);
    await this.#store.createState({
      stateHash,
      org: actor.org,
      user: actor.user,
      verifierEnc: encrypt(verifier, this.#key, `state:${stateHash}`),
      expiresAt: this.#now() + STATE_MINUTES * 60_000,
    });
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: this.#cfg.clientId,
      redirect_uri: this.#cfg.redirectUri,
      scope: this.#cfg.scope,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    return `${this.#cfg.loginUrl}/services/oauth2/authorize?${q}`;
  }

  /** Returns the actor that was connected. Throws OAuthError (reason for the audit, never shown with details). */
  async handleCallback({ code, state }) {
    if (typeof code !== 'string' || typeof state !== 'string' || !code || !state || code.length > 600 || state.length > 100) throw new OAuthError('parámetros');
    const stateHash = sha256(state);
    const row = await this.#store.consumeState(stateHash, this.#now());
    if (!row) throw new OAuthError('state desconocido o caducado');
    const actor = { org: row.org, user: row.user };
    let verifier;
    try {
      verifier = decrypt(row.verifierEnc, this.#key, `state:${stateHash}`);
    } catch {
      throw new OAuthError('state ilegible');
    }
    const body = await this.#token({ grant_type: 'authorization_code', code, redirect_uri: this.#cfg.redirectUri, code_verifier: verifier });
    const refresh = body.refresh_token;
    if (!refresh || !body.access_token) throw new OAuthError('respuesta sin tokens');
    const instanceUrl = this.#checkInstance(body.instance_url);
    // The token must belong to the Salesforce user that started the flow (a login-CSRF would otherwise link someone else's account).
    const ident = String(body.id ?? '').match(/\/id\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)$/);
    if (!ident || !sameSfId(ident[1], actor.org) || !sameSfId(ident[2], actor.user)) {
      await this.#revoke(refresh).catch(() => {});
      throw new OAuthError('la cuenta autorizada no es la del usuario');
    }
    this.#bump(actor);
    await this.#store.saveToken({ ...this.#ids(actor), refreshEnc: encrypt(refresh, this.#key, aadOf(actor)), instanceUrl });
    this.#cache.set(aadOf(actor), { token: body.access_token, instanceUrl, until: this.#now() + ACCESS_DEFAULT_MS });
    return actor;
  }

  /** { token, instanceUrl } to call Salesforce as this user. Without a connection (or if it was revoked): a 401 SalesforceError. */
  async accessToken(actor) {
    const k = aadOf(actor);
    const hit = this.#cache.get(k);
    if (hit && hit.until - ACCESS_SKEW_MS > this.#now()) return hit;
    if (!this.#inflight.has(k)) this.#inflight.set(k, this.#refresh(actor).finally(() => this.#inflight.delete(k)));
    return this.#inflight.get(k);
  }

  /** The access token was rejected: forget it so the next call refreshes. */
  invalidate(actor) {
    this.#cache.delete(aadOf(actor));
  }

  async isConnected(actor) {
    return Boolean(await this.#store.getToken(actor));
  }

  async disconnect(actor) {
    this.#bump(actor);
    const row = await this.#store.getToken(actor);
    this.#cache.delete(aadOf(actor));
    if (!row) return false;
    try {
      await this.#revoke(decrypt(row.refreshEnc, this.#key, aadOf(actor)));
    } catch {
      /* Revoking at Salesforce is best effort; the local copy is deleted regardless */
    }
    return this.#store.deleteToken(actor);
  }

  async #refresh(actor) {
    const k = aadOf(actor);
    const generation = this.#generation.get(k) ?? 0;
    const row = await this.#store.getToken(actor);
    if (!row) throw reconnect();
    let refresh;
    try {
      refresh = decrypt(row.refreshEnc, this.#key, k);
    } catch {
      // Not deleted: a wrong or swapped key must not destroy every connection. Restoring the key brings them back.
      throw new SalesforceError('La conexión con Salesforce no está disponible ahora mismo. Avisa a un administrador de Praxon.', 503);
    }
    let body;
    try {
      body = await this.#token({ grant_type: 'refresh_token', refresh_token: refresh });
    } catch (err) {
      if (err instanceof OAuthError && err.reason === 'invalid_grant') {
        // Only the row that was read: a reconnection in the meantime saved a new one that must stay.
        await this.#store.deleteToken(actor, { ifRefreshEnc: row.refreshEnc });
        if ((this.#generation.get(k) ?? 0) === generation) this.#cache.delete(k);
        throw reconnect();
      }
      throw new SalesforceError('Salesforce no responde ahora mismo. Inténtalo de nuevo en un momento.', 503);
    }
    if (typeof body.access_token !== 'string' || !body.access_token) throw new SalesforceError('Salesforce no responde ahora mismo. Inténtalo de nuevo en un momento.', 503);
    const instanceUrl = this.#checkInstance(body.instance_url ?? row.instanceUrl);
    if ((this.#generation.get(k) ?? 0) !== generation) {
      // Disconnected or reconnected while the refresh was in flight: the newer state wins.
      const hit = this.#cache.get(k);
      if (hit && hit.until - ACCESS_SKEW_MS > this.#now()) return hit;
      throw reconnect();
    }
    // Refresh token rotation: the new one replaces the old one (only if the stored row is still the one that was used).
    if (typeof body.refresh_token === 'string' && body.refresh_token && body.refresh_token !== refresh) {
      await this.#store.replaceRefresh({ ...this.#ids(actor), expected: row.refreshEnc, refreshEnc: encrypt(body.refresh_token, this.#key, k) });
    }
    const entry = { token: body.access_token, instanceUrl, until: this.#now() + ACCESS_DEFAULT_MS };
    this.#cache.set(k, entry);
    this.#store.touch(actor).catch(() => {});
    return entry;
  }

  #bump(actor) {
    const k = aadOf(actor);
    this.#generation.set(k, (this.#generation.get(k) ?? 0) + 1);
  }

  #ids = (a) => ({ org: a.org, user: a.user });

  #checkInstance(url) {
    const origin = safeOrigin(url, INSTANCE_HOST);
    if (!origin) throw new OAuthError('instance_url no permitida');
    return origin;
  }

  async #token(params) {
    let res;
    try {
      res = await this.#fetch(`${this.#cfg.loginUrl}/services/oauth2/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ client_id: this.#cfg.clientId, client_secret: this.#cfg.clientSecret, ...params }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new OAuthError('sin respuesta');
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new OAuthError(json.error === 'invalid_grant' ? 'invalid_grant' : `token ${res.status}`);
    return json;
  }

  async #revoke(token) {
    await this.#fetch(`${this.#cfg.loginUrl}/services/oauth2/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(10_000),
    });
  }
}

const reconnect = () => new SalesforceError('Tu cuenta de Salesforce no está conectada a Praxon. Pulsa «Conectar con Salesforce» en el panel y vuelve a intentarlo.', 401);
