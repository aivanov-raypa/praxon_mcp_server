import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, hashPassword, safeEqual, verifyPassword } from '../../src/security/crypto.js';
import { base32Decode, base32Encode, generateSecret, hotp, otpauthUri, verifyTotp } from '../../src/admin/totp.js';

const KEY = 'ab'.repeat(32);

describe('password hashing', () => {
  it('verifies the right password and rejects the wrong one or a malformed hash', async () => {
    const h = await hashPassword('a long and good password');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('a long and good password', h)).toBe(true);
    expect(await verifyPassword('another password!!', h)).toBe(false);
    expect(await verifyPassword('x', 'not-a-hash')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$99999999999$8$1$aa$bb')).toBe(false);
  });
  it('salts every hash differently', async () => {
    expect(await hashPassword('same password here')).not.toBe(await hashPassword('same password here'));
  });
});

describe('encryption of the TOTP secret', () => {
  it('round-trips and detects tampering or a wrong key', () => {
    const c = encrypt('JBSWY3DPEHPK3PXP', KEY);
    expect(decrypt(c, KEY)).toBe('JBSWY3DPEHPK3PXP');
    expect(() => decrypt(c, 'cd'.repeat(32))).toThrow();
    const parts = c.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decrypt(parts.join('.'), KEY)).toThrow();
    expect(() => decrypt('garbage', KEY)).toThrow();
  });
  it('binds the ciphertext to its owner (AAD)', () => {
    const c = encrypt('SECRET', KEY, 'a@raypa.com');
    expect(decrypt(c, KEY, 'a@raypa.com')).toBe('SECRET');
    expect(() => decrypt(c, KEY, 'b@raypa.com')).toThrow();
  });
  it('safeEqual handles different lengths', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('TOTP (RFC 6238 / RFC 4226)', () => {
  const rfcSecret = base32Encode(Buffer.from('12345678901234567890'));
  it('matches the RFC 4226 test vectors', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676'];
    expected.forEach((code, i) => expect(hotp(rfcSecret, i)).toBe(code));
  });
  it('matches the RFC 6238 vector (time 59 s => 94287082, last 6 digits 287082)', () => {
    expect(verifyTotp(rfcSecret, '287082', 59_000, 0)).toBe(1);
  });
  it('accepts one step of drift, rejects more, and rejects bad input', () => {
    const t = 1_700_000_000_000;
    const step = Math.floor(t / 30_000);
    const code = hotp(rfcSecret, step);
    expect(verifyTotp(rfcSecret, code, t)).toBe(step);
    expect(verifyTotp(rfcSecret, code, t + 30_000)).toBe(step);
    expect(verifyTotp(rfcSecret, code, t + 90_000)).toBeNull();
    expect(verifyTotp(rfcSecret, '12345', t)).toBeNull();
    expect(verifyTotp(rfcSecret, 'abcdef', t)).toBeNull();
  });
  it('base32 round-trips and generates 160-bit secrets; the URI carries issuer and secret', () => {
    const s = generateSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Encode(base32Decode(s))).toBe(s);
    expect(() => base32Decode('1!')).toThrow();
    expect(otpauthUri({ email: 'a@b.c', secret: s })).toContain(`secret=${s}&issuer=Praxon`);
  });
});

describe('password hashing under load', () => {
  it('a flood is queued and, beyond the queue, refused with a 503 instead of exhausting the server', async () => {
    const stored = await hashPassword('correct horse battery staple');
    const attempts = await Promise.allSettled(Array.from({ length: 40 }, () => verifyPassword('wrong password here', stored)));
    const refused = attempts.filter((a) => a.status === 'rejected' && a.reason.status === 503);
    expect(refused.length).toBeGreaterThan(0);
    expect(attempts.some((a) => a.status === 'fulfilled' && a.value === false)).toBe(true);
    expect(await verifyPassword('correct horse battery staple', stored)).toBe(true); // recovers afterwards
  });
});
