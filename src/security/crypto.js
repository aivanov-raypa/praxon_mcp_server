import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptRaw = promisify(scrypt);

/** Password hashing is expensive on purpose: at most MAX_HASHING run at once and a short queue waits; beyond that the caller gets a 503. */
const MAX_HASHING = 2;
const MAX_QUEUED = 16;
let hashing = 0;
const waiting = [];
export class BusyError extends Error {
  constructor() {
    super('busy');
    this.name = 'BusyError';
    this.status = 503;
  }
}
async function scryptAsync(...args) {
  if (hashing >= MAX_HASHING) {
    if (waiting.length >= MAX_QUEUED) throw new BusyError();
    await new Promise((resolve) => waiting.push(resolve));
  } else {
    hashing++;
  }
  try {
    return await scryptRaw(...args);
  } finally {
    const next = waiting.shift();
    if (next) next(); // hands its slot over
    else hashing--;
  }
}
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 64;
const MAXMEM = 128 * N * R * 2;

export const MIN_PASSWORD_LENGTH = 14;

/** scrypt hash in a self-describing format: scrypt$N$r$p$salt$key (base64). */
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** Constant-time comparison. Returns false (never throws) for malformed hashes. */
export async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  if (![n, r, p].every(Number.isInteger) || n > 2 ** 20) return false;
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  try {
    const key = await scryptAsync(password, salt, expected.length, { N: n, r, p, maxmem: 128 * n * r * 2 });
    return timingSafeEqual(key, expected);
  } catch (err) {
    if (err instanceof BusyError) throw err;
    return false;
  }
}

/**
 * AES-256-GCM. `keyHex` is 64 hex characters. `aad` binds the ciphertext to its owner (it cannot be moved to another row).
 * Output: v1.iv.tag.ciphertext (base64url).
 */
export function encrypt(plain, keyHex, aad = '') {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv, { authTagLength: 16 });
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

export function decrypt(token, keyHex, aad = '') {
  const [v, iv, tag, ct] = String(token).split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('invalid encrypted value');
  const d = createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const hmac = (key, data) => createHmac('sha256', key).update(data).digest('hex');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** Constant-time string equality (different lengths are simply unequal). */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
