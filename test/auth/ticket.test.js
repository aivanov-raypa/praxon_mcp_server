import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MemoryTicketStore, TicketVerifier, ticketFromProtocols } from '../../src/auth/ticket.js';

import { keys, other, pem, sign } from '../support/ticket-helpers.js';

const make = (extra = {}) => new TicketVerifier({ publicKey: pem, audience: 'praxon-prod', issuer: 'salesforce-raypa', orgId: '00Dxx0000000001', allowedOrigins: ['https://raypa.lightning.force.com'], store: new MemoryTicketStore(), ...extra });
const ORIGIN = { origin: 'https://raypa.lightning.force.com' };
const reason = async (p) => p.then(() => null, (e) => e.reason);

describe('TicketVerifier', () => {
  it('accepts a valid ticket and builds the identity (Praxon roles only)', async () => {
    const id = await make().verify(sign(), ORIGIN);
    expect(id).toMatchObject({ kind: 'salesforce', org: '00Dxx0000000001', user: '005xx0000000001', email: null, displayEmail: 'ana@raypa.com', roles: ['Praxon_Read'], groups: ['base', 'sf-read'], key: 'sf:00Dxx0000000001:005xx0000000001' });
    expect(id.expiresAt).toBeGreaterThan(Date.now());
  });

  it('a ticket is only valid once', async () => {
    const v = make();
    const t = sign();
    await v.verify(t, ORIGIN);
    expect(await reason(v.verify(t, ORIGIN))).toBe('already used');
  });

  it('rejects foreign signature, alg none/HS256, audience, issuer, org and origin', async () => {
    const v = make();
    expect(await reason(v.verify(sign({}, { key: other.privateKey }), ORIGIN))).toBe('signature');
    expect(await reason(v.verify(sign({}, { header: { alg: 'none' } }), ORIGIN))).toBe('algorithm');
    expect(await reason(v.verify(sign({}, { header: { alg: 'HS256' } }), ORIGIN))).toBe('algorithm');
    expect(await reason(v.verify(sign({ aud: 'otra-instancia' }), ORIGIN))).toBe('audience');
    expect(await reason(v.verify(sign({ iss: 'otro' }), ORIGIN))).toBe('issuer');
    expect(await reason(v.verify(sign({ org: '00Dxx0000000099' }), ORIGIN))).toBe('org not allowed');
    expect(await reason(v.verify(sign(), { origin: 'https://evil.example' }))).toBe('origin');
    expect(await reason(v.verify(sign(), {}))).toBe('origin');
  });

  it('rejects expired, future and long-lived tickets; a rejection does not consume the ticket', async () => {
    const v = make();
    const now = Math.floor(Date.now() / 1000);
    expect(await reason(v.verify(sign({ iat: now - 200, exp: now - 100 }), ORIGIN))).toBe('expired');
    expect(await reason(v.verify(sign({ iat: now + 100, exp: now + 150 }), ORIGIN))).toBe('issued in the future');
    expect(await reason(v.verify(sign({ exp: now + 3600 }), ORIGIN))).toBe('lifetime too long');
    const t = sign();
    expect(await reason(v.verify(t, { origin: 'https://evil.example' }))).toBe('origin');
    expect(await reason(v.verify(t, ORIGIN))).toBeNull();
  });

  it('rejects garbage and tickets without a user or without jti', async () => {
    const v = make();
    expect(await reason(v.verify('abc', ORIGIN))).toBe('format');
    expect(await reason(v.verify(undefined, ORIGIN))).toBe('format');
    expect(await reason(v.verify(sign({ sub: '' }), ORIGIN))).toBe('user');
    expect(await reason(v.verify(sign({ jti: 'corto' }), ORIGIN))).toBe('id');
  });

  it('with no Praxon permission there is no connection, even if the signature is good', async () => {
    const v = make();
    expect(await reason(v.verify(sign({ roles: ['Bypass_Case_Process'] }), ORIGIN))).toBe('no Praxon permission');
    expect(await reason(v.verify(sign({ roles: [] }), ORIGIN))).toBe('no Praxon permission');
  });

  it('bounds org, user, jti and dates', async () => {
    const v = make();
    expect(await reason(v.verify(sign({ org: 'x'.repeat(40) }), ORIGIN))).toBe('org');
    expect(await reason(v.verify(sign({ sub: "005'; drop table" }), ORIGIN))).toBe('user');
    expect(await reason(v.verify(sign({ jti: 'j'.repeat(200) }), ORIGIN))).toBe('id');
    const now = Math.floor(Date.now() / 1000);
    expect(await reason(v.verify(sign({ iat: now + 0.5, exp: now + 60.5 }), ORIGIN))).toBe('dates');
    expect(await reason(v.verify('a.b.c d', ORIGIN))).toBe('format');
  });

  it('a used ticket cannot be replayed, not even within the clock skew', async () => {
    let t = Date.now();
    const v = make({ now: () => t });
    const now = Math.floor(t / 1000);
    const tk = sign({ iat: now, exp: now + 60 });
    await v.verify(tk, ORIGIN);
    t += 63_000; // exp already passed but within the 5 s skew
    expect(await reason(v.verify(tk, ORIGIN))).not.toBeNull();
  });

  it('accepts several keys to rotate the certificate and requires org and origins', async () => {
    const v = make({ publicKey: [other.publicKey.export({ type: 'spki', format: 'pem' }), pem] });
    expect(await reason(v.verify(sign(), ORIGIN))).toBeNull();
    expect(() => make({ orgId: null })).toThrow(/org/);
    expect(() => make({ allowedOrigins: [] })).toThrow(/orígenes/);
  });

  it('does not accept a non-RSA key', () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'pem' });
    expect(() => make({ publicKey: ec })).toThrow(/RSA/);
  });
});

describe('ticketFromProtocols', () => {
  it('reads the ticket from the subprotocol, not from anything else', () => {
    expect(ticketFromProtocols('praxon.v1, abc.def.ghi')).toBe('abc.def.ghi');
    expect(ticketFromProtocols('abc.def.ghi')).toBeNull();
    expect(ticketFromProtocols('praxon.v1')).toBeNull();
    expect(ticketFromProtocols(undefined)).toBeNull();
  });
});
