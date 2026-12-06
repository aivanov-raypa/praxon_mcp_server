import { timingSafeEqual } from 'node:crypto';

import { GROUPS, cleanGroups } from '../tools/groups.js';

const VERIFY_CACHE_MS = 60_000;
export const DEVICE_PREFIX = 'pxd_';

const bearer = (header) => (String(header ?? '').startsWith('Bearer ') ? String(header).slice(7).trim() : '');

function sameToken(given, expected) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b); // constant time
}

/**
 * Identifies who is connecting. Two kinds of credential:
 *  - device token (pxd_…): issued by MyRAYPA on pairing, one per phone and revocable. Verified in MyRAYPA.
 *  - shared PRAXON_TOKEN (development only; disabled with ALLOW_LEGACY_TOKEN=false).
 */
export class DeviceAuth {
  #config;
  #myraypa;
  #now;
  #cache = new Map(); // token -> { at, identity|null }

  constructor({ config, myraypa, now = Date.now }) {
    this.#config = config;
    this.#myraypa = myraypa;
    this.#now = now;
  }

  /**
   * @param {string} header  Authorization
   * @param {{gatewayUser?: string}} [extra]  gatewayUser: X-Praxon-User header (email forwarded by MyRAYPA's web gateway)
   * @returns {Promise<null | {denied:true} | {kind:'legacy'|'device'|'gateway', user:string, email:string|null, deviceId:string|null, key:string, groups:string[], token?:string}>}
   *   null = invalid credential (counts as a failed attempt); { denied } = legitimate gateway but that person has no web access.
   */
  async authenticate(header, { gatewayUser } = {}) {
    const token = bearer(header);
    if (!token) return null;
    if (this.#config.GATEWAY_TOKEN && gatewayUser !== undefined && sameToken(token, this.#config.GATEWAY_TOKEN)) {
      return (await this.verifyUser(gatewayUser)) ?? { denied: true };
    }
    if (token.startsWith(DEVICE_PREFIX)) return this.verify(token);
    if (this.#config.ALLOW_LEGACY_TOKEN && sameToken(token, this.#config.PRAXON_TOKEN)) {
      return { kind: 'legacy', user: this.#config.PRAXON_USER, email: null, deviceId: null, key: 'legacy', groups: [...GROUPS] };
    }
    return null;
  }

  /** Verifies in MyRAYPA that a person can use Praxon from the web. `fresh` ignores the cache. null if not. Throws if MyRAYPA does not respond. */
  async verifyUser(emailRaw, { fresh = false } = {}) {
    const email = String(emailRaw ?? '').toLowerCase().trim();
    if (!email || email.length > 200 || !email.includes('@')) return null;
    const cacheKey = `gw:${email}`;
    const hit = this.#cache.get(cacheKey);
    if (!fresh && hit && this.#now() - hit.at < VERIFY_CACHE_MS) return hit.identity;
    const r = await this.#myraypa.verifyUser(email);
    const identity = r?.ok && r.webEnabled === true
      ? { kind: 'gateway', user: r.username || r.email, email: r.email, deviceId: null, key: `web:${r.email}`, groups: cleanGroups(r.groups) }
      : null;
    this.#cache.set(cacheKey, { at: this.#now(), identity });
    return identity;
  }

  /** Verifies a device token. `fresh` ignores the cache (revocations). Throws if MyRAYPA does not respond. */
  async verify(token, { fresh = false } = {}) {
    const hit = this.#cache.get(token);
    if (!fresh && hit && this.#now() - hit.at < VERIFY_CACHE_MS) return hit.identity;
    const r = await this.#myraypa.verifyDevice(token);
    const identity = r?.ok
      ? { kind: 'device', user: r.username || r.email, email: r.email, deviceId: r.deviceId, key: `device:${r.deviceId}`, token, groups: cleanGroups(r.groups) }
      : null;
    this.#cache.set(token, { at: this.#now(), identity });
    if (this.#cache.size > 500) for (const [k, v] of this.#cache) if (this.#now() - v.at > VERIFY_CACHE_MS) this.#cache.delete(k);
    return identity;
  }
}
