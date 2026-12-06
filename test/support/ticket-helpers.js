import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';

export const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const pem = keys.publicKey.export({ type: 'spki', format: 'pem' });
const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function sign(claims = {}, { key = keys.privateKey, header = { alg: 'RS256', typ: 'JWT' } } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = { iss: 'salesforce-raypa', aud: 'praxon-prod', org: '00Dxx0000000001', sub: '005xx0000000001', email: 'Ana@Raypa.com', roles: ['Praxon_Read', 'Bypass_Case_Process'], jti: randomUUID(), iat: now, exp: now + 60, ...claims };
  const input = `${enc(header)}.${enc(body)}`;
  const sig = createSign('RSA-SHA256').update(input).sign(key).toString('base64url');
  return `${input}.${sig}`;
}

