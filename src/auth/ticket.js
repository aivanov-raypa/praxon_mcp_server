import { createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { SF_ID, id15, sameSfId } from '../lib/salesforce.js';
import { groupsForRoles } from '../tools/groups.js';

/** Salesforce custom permissions Praxon recognizes (from lowest to highest). */
export const SF_ROLES = ['Praxon_Read', 'Praxon_Write', 'Praxon_Supervisor'];

export class TicketError extends Error {
  constructor(reason) {
    super(`invalid ticket: ${reason}`);
    this.name = 'TicketError';
    this.reason = reason;
  }
}

/** Registry of used tickets, in memory (tests, or a single process). */
export class MemoryTicketStore {
  #seen = new Map();

  async consume(jti, expSeconds, now = Date.now()) {
    for (const [k, exp] of this.#seen) if (exp * 1000 < now) this.#seen.delete(k);
    if (this.#seen.has(jti)) return false;
    this.#seen.set(jti, expSeconds);
    return true;
  }
}

/** Registry of used tickets in PostgreSQL: single use survives restarts and holds across several replicas. */
export class PgTicketStore {
  #db;

  constructor(db) {
    this.#db = db;
  }

  async consume(jti, expSeconds) {
    await this.#db.query('delete from used_tickets where expires_at < now()');
    const { rows } = await this.#db.query(
      'insert into used_tickets (jti, expires_at) values ($1, to_timestamp($2)) on conflict (jti) do nothing returning jti',
      [jti, expSeconds],
    );
    return rows.length === 1;
  }
}

/** Salesforce Id of 15 or 18 characters: the only thing accepted as org or user (bounds what reaches audit and keys). */
const B64URL = /^[A-Za-z0-9_-]+$/;
const b64 = (s) => Buffer.from(s, 'base64url');
const parseJson = (buf) => {
  try {
    const v = JSON.parse(buf.toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

/**
 * Verifies the ticket signed by Salesforce (Apex, Auth.JWS with the org's certificate). It only knows the PUBLIC key.
 * Checks: RS256 algorithm (never none/HS*), signature, issuer, audience (this instance), expiry (with maximum lifetime),
 * org, user, unique identifier (single use) and, if requested, the connection origin.
 */
export class TicketVerifier {
  #keys;

  /**
   * publicKey: PEM of the public key or of the X.509 certificate exported from Salesforce.
   * audience: identifier of this instance (aud claim). issuer: expected iss claim.
   * orgId: if given, only tickets from that Salesforce org are accepted.
   */
  constructor({ publicKey, audience, issuer, orgId = null, maxLifetimeSeconds = 120, clockSkewSeconds = 5, sessionSeconds = 3600, allowedOrigins = [], store = new MemoryTicketStore(), now = () => Date.now() }) {
    if (!publicKey || (Array.isArray(publicKey) && !publicKey.length)) throw new Error('falta la clave pública del ticket');
    if (!orgId) throw new Error('falta la org de Salesforce (orgId): sin ella se aceptaría cualquier org');
    if (!allowedOrigins.length) throw new Error('faltan los orígenes permitidos del ticket');
    if (!audience) throw new Error('falta el destinatario (audience) del ticket');
    if (!issuer) throw new Error('falta el emisor (issuer) del ticket');
    // Several keys allow rotating the Salesforce certificate without cutting service: any of the list is accepted.
    this.#keys = [].concat(publicKey).map((k) => createPublicKey(k));
    if (this.#keys.some((k) => k.asymmetricKeyType !== 'rsa' || (k.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)) throw new Error('la clave del ticket debe ser RSA de al menos 2048 bits');
    Object.assign(this, { audience, issuer, orgId, maxLifetimeSeconds, clockSkewSeconds, sessionSeconds, store, now });
    this.allowedOrigins = allowedOrigins.map((o) => o.toLowerCase());
  }

  async verify(token, { origin = null } = {}) {
    if (typeof token !== 'string' || token.length > 4096) throw new TicketError('format');
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every((p) => B64URL.test(p))) throw new TicketError('format');
    const header = parseJson(b64(parts[0]));
    const claims = parseJson(b64(parts[1]));
    if (!header || !claims) throw new TicketError('format');
    if (header.alg !== 'RS256') throw new TicketError('algorithm');
    const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = b64(parts[2]);
    const ok = this.#keys.some((k) => cryptoVerify('RSA-SHA256', signed, k, signature));
    if (!ok) throw new TicketError('signature');

    if (claims.iss !== this.issuer) throw new TicketError('issuer');
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(this.audience)) throw new TicketError('audience');
    const nowS = Math.floor(this.now() / 1000);
    if (!Number.isInteger(claims.exp) || !Number.isInteger(claims.iat)) throw new TicketError('dates');
    if (claims.exp + this.clockSkewSeconds < nowS) throw new TicketError('expired');
    if (claims.iat - this.clockSkewSeconds > nowS) throw new TicketError('issued in the future');
    if (claims.exp - claims.iat > this.maxLifetimeSeconds) throw new TicketError('lifetime too long');
    if (typeof claims.org !== 'string' || !SF_ID.test(claims.org)) throw new TicketError('org');
    if (this.orgId && !sameSfId(claims.org, this.orgId)) throw new TicketError('org not allowed');
    if (typeof claims.sub !== 'string' || !SF_ID.test(claims.sub)) throw new TicketError('user');
    if (typeof claims.jti !== 'string' || claims.jti.length < 16 || claims.jti.length > 128) throw new TicketError('id');
    if (this.allowedOrigins.length && !this.allowedOrigins.includes(String(origin ?? '').toLowerCase())) throw new TicketError('origin');

    // Without any Praxon permission there is no connection, even if the signature is good.
    const roles = (Array.isArray(claims.roles) ? claims.roles : []).filter((r) => SF_ROLES.includes(r));
    if (!roles.length) throw new TicketError('no Praxon permission');

    // Last step: spend the ticket. If anything before fails, the ticket is not consumed. It is remembered beyond exp to cover clock skew.
    if (!(await this.store.consume(claims.jti, claims.exp + this.clockSkewSeconds + 60, this.now()))) throw new TicketError('already used');

    return {
      kind: 'salesforce',
      // 15 characters, always: the same person gets one key, one connection and one encryption binding whichever form Apex used.
      org: id15(claims.org),
      user: id15(claims.sub),
      // The Salesforce email is editable and unverified: it is not used as identity (neither toward MyRAYPA nor as a key). It is only displayed.
      email: null,
      displayEmail: typeof claims.email === 'string' ? claims.email.slice(0, 254).toLowerCase() : null,
      name: typeof claims.name === 'string' ? claims.name.slice(0, 120) : null,
      roles,
      key: `sf:${id15(claims.org)}:${id15(claims.sub)}`,
      groups: groupsForRoles(roles),
      expiresAt: this.now() + this.sessionSeconds * 1000,
      jti: claims.jti,
    };
  }
}

/** Extracts the ticket from Sec-WebSocket-Protocol: `praxon.v1, <jwt>`. Never from the URL. */
export function ticketFromProtocols(header) {
  const list = String(header ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!list.includes('praxon.v1')) return null;
  return list.find((s) => s !== 'praxon.v1') ?? null;
}
