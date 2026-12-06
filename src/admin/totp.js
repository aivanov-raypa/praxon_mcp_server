import { createHmac, randomBytes } from 'node:crypto';
import { safeEqual } from '../security/crypto.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of String(str).toUpperCase().replace(/=+$/, '')) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('invalid base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const generateSecret = () => base32Encode(randomBytes(20));

/** RFC 4226 HOTP (HMAC-SHA1, dynamic truncation). */
export function hotp(secretBase32, counter, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', base32Decode(secretBase32)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const code = (h.readUInt32BE(o) & 0x7fffffff) % 10 ** digits;
  return String(code).padStart(digits, '0');
}

/**
 * Checks a 6-digit code against the current 30 s step and one step either side (clock drift).
 * Returns the matching step number or null. The caller must reject a step that was already used (replay).
 */
export function verifyTotp(secretBase32, code, nowMs = Date.now(), window = 1) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const step = Math.floor(nowMs / 1000 / STEP_SECONDS);
  let found = null;
  for (let d = -window; d <= window; d++) {
    // No early exit: the work does not depend on which step matched.
    if (safeEqual(hotp(secretBase32, step + d), String(code)) && found === null) found = step + d;
  }
  return found;
}

export function otpauthUri({ email, secret, issuer = 'Praxon' }) {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
}
