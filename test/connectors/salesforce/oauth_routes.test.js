import { PGlite } from '@electric-sql/pglite';
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PgTicketStore, TicketVerifier } from '../../../src/auth/ticket.js';
import { RateLimiter } from '../../../src/server/rate_limiter.js';
import { migrate } from '../../../src/db/schema.js';
import { createOAuthHandler } from '../../../src/connectors/salesforce/oauth_routes.js';
import { OAuthError } from '../../../src/connectors/salesforce/oauth.js';
import { keys, sign } from '../../support/ticket-helpers.js';

const ORIGIN = 'https://raypa.lightning.force.com';
const pem = keys.publicKey.export({ type: 'spki', format: 'pem' });
let db;
let server;
let base;
let oauth;
let events;

beforeEach(async () => {
  db = new PGlite();
  await migrate(db);
  events = [];
  oauth = {
    startUrl: async (actor) => `https://login.salesforce.com/authorize?u=${actor.user}`,
    isConnected: async () => true,
    disconnect: async () => true,
    handleCallback: async ({ code, state }) => {
      if (state !== 'bueno') throw new OAuthError('state desconocido o caducado');
      return { org: '00Dxx0000000001', user: '005xx0000000001', code };
    },
  };
  const ticketVerifier = new TicketVerifier({ publicKey: pem, audience: 'praxon-prod', issuer: 'salesforce-raypa', orgId: '00Dxx0000000001', allowedOrigins: [ORIGIN], store: new PgTicketStore(db), sessionSeconds: 1800 });
  const handler = createOAuthHandler({ oauth, ticketVerifier, allowedOrigins: [ORIGIN], audit: { record: async (e) => events.push(e) }, limiter: new RateLimiter({ max: 30, windowMs: 60_000 }), ipOf: (req) => req.socket.remoteAddress });
  server = createServer((req, res) => handler(req, res).catch(() => res.writeHead(500).end()));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  await db.close();
});

const call = (path, { method = 'GET', origin = ORIGIN, ticket = sign() } = {}) =>
  fetch(base + path, { method, headers: { ...(origin ? { origin } : {}), ...(ticket ? { authorization: `Bearer ${ticket}` } : {}) } });

describe('/sf/oauth from the panel', () => {
  it('start returns the authorization URL for the ticket user, with CORS only for the allowed origin, and audits it', async () => {
    const res = await call('/sf/oauth/start', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect((await res.json()).url).toContain('u=005xx0000000001');
    expect(events[0]).toMatchObject({ event: 'sf_oauth_started', org: '00Dxx0000000001', user: '005xx0000000001' });
  });
  it('answers the preflight for the allowed origin and refuses any other origin', async () => {
    const pre = await fetch(`${base}/sf/oauth/start`, { method: 'OPTIONS', headers: { origin: ORIGIN } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-headers')).toMatch(/Authorization/);
    expect((await call('/sf/oauth/start', { method: 'POST', origin: 'https://evil.example' })).status).toBe(403);
    expect((await call('/sf/oauth/start', { method: 'POST', origin: null })).status).toBe(403);
  });
  it('needs a valid single-use ticket', async () => {
    expect((await call('/sf/oauth/start', { method: 'POST', ticket: null })).status).toBe(401);
    expect((await call('/sf/oauth/start', { method: 'POST', ticket: 'basura' })).status).toBe(401);
    const once = sign();
    expect((await call('/sf/oauth/status', { ticket: once })).status).toBe(200);
    expect((await call('/sf/oauth/status', { ticket: once })).status).toBe(401);
  });
  it('status and disconnect work for the ticket user', async () => {
    expect(await (await call('/sf/oauth/status')).json()).toEqual({ connected: true });
    expect(await (await call('/sf/oauth/disconnect', { method: 'POST' })).json()).toEqual({ disconnected: true });
    expect(events.at(-1)).toMatchObject({ event: 'sf_oauth_disconnected' });
    expect((await call('/sf/oauth/nada')).status).toBe(404);
  });
});

describe('/sf/oauth/callback', () => {
  it('shows a plain success page and audits the connection', async () => {
    const res = await fetch(`${base}/sf/oauth/callback?code=C&state=bueno`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Salesforce conectado');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(events[0]).toMatchObject({ event: 'sf_oauth_connected', user: '005xx0000000001' });
  });
  it('a failure gives a generic page, with the reason only in the audit', async () => {
    const res = await fetch(`${base}/sf/oauth/callback?code=C&state=malo`);
    const html = await res.text();
    expect(res.status).toBe(400);
    expect(html).toContain('No se ha conectado');
    expect(html).not.toContain('state');
    expect(events[0]).toMatchObject({ event: 'sf_oauth_failed', reason: 'state desconocido o caducado' });
  });
  it('an error returned by Salesforce (the user said no) is handled the same way', async () => {
    const res = await fetch(`${base}/sf/oauth/callback?error=access_denied&error_description=hola`);
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain('hola');
  });
});

describe('/sf/oauth rate limit', () => {
  it('a limited request still carries the CORS headers for the allowed origin, so the panel can read the 429', async () => {
    const ticketVerifier = new TicketVerifier({ publicKey: pem, audience: 'praxon-prod', issuer: 'salesforce-raypa', orgId: '00Dxx0000000001', allowedOrigins: [ORIGIN], store: new PgTicketStore(db), sessionSeconds: 1800 });
    const handler = createOAuthHandler({ oauth, ticketVerifier, allowedOrigins: [ORIGIN], audit: { record: async () => {} }, limiter: new RateLimiter({ max: 1, windowMs: 60_000 }), ipOf: (req) => req.socket.remoteAddress });
    const s = createServer((req, res) => handler(req, res).catch(() => res.writeHead(500).end()));
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${s.address().port}/sf/oauth/status`;
      await fetch(url, { headers: { origin: ORIGIN } });
      const limited = await fetch(url, { headers: { origin: ORIGIN } });
      expect(limited.status).toBe(429);
      expect(limited.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      const other = await fetch(url, { headers: { origin: 'https://evil.example' } });
      expect(other.status).toBe(429);
      expect(other.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await new Promise((r) => s.close(r));
    }
  });
});
