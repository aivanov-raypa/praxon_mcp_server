import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../../../src/db/schema.js';
import { OAuthError, SalesforceOAuth } from '../../../src/connectors/salesforce/oauth.js';
import { PgOAuthStore } from '../../../src/connectors/salesforce/oauth_store.js';
import { HttpSalesforce } from '../../../src/connectors/salesforce/http_client.js';
import { SalesforceError } from '../../../src/connectors/salesforce/errors.js';

const KEY = 'a'.repeat(64);
const ACTOR = { org: '00Dxx0000000001', user: '005xx0000000001' };
const CFG = { clientId: 'cid', clientSecret: 'secret', redirectUri: 'https://praxon.example/sf/oauth/callback', loginUrl: 'https://login.salesforce.com' };
const tokenBody = (over = {}) => ({ access_token: 'AT1', refresh_token: 'RT1', instance_url: 'https://raypa.my.salesforce.com', id: `https://login.salesforce.com/id/${ACTOR.org}/${ACTOR.user}`, ...over });
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

let db;
let store;
let calls;
let handler;
let t;
const make = () => {
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? Object.fromEntries(init.body) : null });
    return handler(String(url), init);
  };
  return new SalesforceOAuth({ cfg: CFG, store, encryptionKey: KEY, fetchImpl, now: () => t });
};
beforeEach(async () => {
  db = new PGlite();
  await migrate(db);
  store = new PgOAuthStore(db);
  calls = [];
  t = Date.now();
  handler = () => json(200, tokenBody());
});
afterEach(() => db.close());

const connect = async (oauth) => {
  const url = new URL(await oauth.startUrl(ACTOR));
  return oauth.handleCallback({ code: 'CODE', state: url.searchParams.get('state') });
};

describe('SalesforceOAuth: connecting', () => {
  it('builds an authorization URL with PKCE (S256) and a state, and stores only the hash of the state', async () => {
    const oauth = make();
    const url = new URL(await oauth.startUrl(ACTOR));
    expect(url.origin + url.pathname).toBe('https://login.salesforce.com/services/oauth2/authorize');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('scope')).toBe('api refresh_token');
    const state = url.searchParams.get('state');
    const { rows } = await db.query('select state_hash, verifier_enc from sf_oauth_states');
    expect(rows).toHaveLength(1);
    expect(rows[0].state_hash).not.toContain(state);
    expect(rows[0].verifier_enc.startsWith('v1.')).toBe(true);
  });
  it('exchanges the code (sending the PKCE verifier), keeps the refresh token encrypted and caches the access token', async () => {
    const oauth = make();
    const started = new URL(await oauth.startUrl(ACTOR));
    const challenge = started.searchParams.get('code_challenge');
    expect(await oauth.handleCallback({ code: 'CODE', state: started.searchParams.get('state') })).toEqual(ACTOR);
    const exchange = calls.find((c) => c.body?.grant_type === 'authorization_code');
    expect(exchange.body.code_verifier.length).toBeGreaterThan(40);
    expect(createHash('sha256').update(exchange.body.code_verifier).digest('base64url')).toBe(challenge);
    const { rows } = await db.query('select refresh_enc, instance_url from sf_oauth_tokens');
    expect(rows[0].refresh_enc).not.toContain('RT1');
    expect(rows[0].instance_url).toBe('https://raypa.my.salesforce.com');
    const n = calls.length;
    expect(await oauth.accessToken(ACTOR)).toMatchObject({ token: 'AT1', instanceUrl: 'https://raypa.my.salesforce.com' });
    expect(calls).toHaveLength(n); // no new call: served from memory
    expect(await oauth.isConnected(ACTOR)).toBe(true);
  });
  it('a state works once, expires, and an unknown one is refused', async () => {
    const oauth = make();
    const state = new URL(await oauth.startUrl(ACTOR)).searchParams.get('state');
    await oauth.handleCallback({ code: 'C', state });
    await expect(oauth.handleCallback({ code: 'C', state })).rejects.toThrow(OAuthError);
    await expect(oauth.handleCallback({ code: 'C', state: 'inventado' })).rejects.toThrow(/state/);
    const old = new URL(await oauth.startUrl(ACTOR)).searchParams.get('state');
    t += 11 * 60_000;
    await expect(oauth.handleCallback({ code: 'C', state: old })).rejects.toThrow(/caducado/);
  });
  it('refuses (and revokes) a token that belongs to another Salesforce user', async () => {
    handler = (url) => (url.endsWith('/token') ? json(200, tokenBody({ id: `https://login.salesforce.com/id/${ACTOR.org}/005xx0000000999` })) : json(200, {}));
    const oauth = make();
    await expect(connect(oauth)).rejects.toThrow(/no es la del usuario/);
    expect(await oauth.isConnected(ACTOR)).toBe(false);
    expect(calls.some((c) => c.url.endsWith('/revoke'))).toBe(true);
  });
  it('refuses an instance URL outside Salesforce domains or without https', async () => {
    for (const bad of ['https://evil.example.com', 'http://raypa.my.salesforce.com', 'https://salesforce.com.evil.io']) {
      handler = () => json(200, tokenBody({ instance_url: bad }));
      await expect(connect(make())).rejects.toThrow(/instance_url/);
    }
  });
  it('the Salesforce error never reaches the caller as detail: the reason is generic', async () => {
    handler = () => json(400, { error: 'invalid_grant', error_description: 'expired authorization code Marta Puig' });
    await expect(connect(make())).rejects.toMatchObject({ reason: 'invalid_grant' });
  });
});

describe('SalesforceOAuth: using the connection', () => {
  it('refreshes when the cached token expires, and does it once for concurrent calls', async () => {
    const oauth = make();
    await connect(oauth);
    t += 30 * 60_000;
    handler = () => json(200, { access_token: 'AT2', instance_url: 'https://raypa.my.salesforce.com' });
    calls = [];
    const [a, b] = await Promise.all([oauth.accessToken(ACTOR), oauth.accessToken(ACTOR)]);
    expect(a.token).toBe('AT2');
    expect(b.token).toBe('AT2');
    expect(calls.filter((c) => c.body?.grant_type === 'refresh_token')).toHaveLength(1);
  });
  it('a revoked refresh token deletes the connection and asks to reconnect', async () => {
    const oauth = make();
    await connect(oauth);
    t += 30 * 60_000;
    handler = () => json(400, { error: 'invalid_grant' });
    await expect(oauth.accessToken(ACTOR)).rejects.toMatchObject({ status: 401 });
    expect(await oauth.isConnected(ACTOR)).toBe(false);
  });
  it('a Salesforce outage is a 503, and the connection is kept', async () => {
    const oauth = make();
    await connect(oauth);
    t += 30 * 60_000;
    handler = () => json(503, {});
    await expect(oauth.accessToken(ACTOR)).rejects.toMatchObject({ status: 503 });
    expect(await oauth.isConnected(ACTOR)).toBe(true);
  });
  it('without a connection it asks to connect', async () => {
    await expect(make().accessToken(ACTOR)).rejects.toMatchObject({ status: 401 });
  });
  it('the stored token is bound to its owner: copied to another user it is useless, and nothing is deleted for it', async () => {
    const oauth = make();
    await connect(oauth);
    const other = { org: ACTOR.org, user: '005xx0000000002' };
    await db.query("insert into sf_oauth_tokens (org, user_id, refresh_enc, instance_url) select org, '005xx0000000002', refresh_enc, instance_url from sf_oauth_tokens");
    calls = [];
    await expect(oauth.accessToken(other)).rejects.toMatchObject({ status: 503 });
    expect(calls).toHaveLength(0); // never reaches Salesforce with an unreadable token
  });
  it('an unreadable stored token (wrong key) is a 503 and is NOT deleted: restoring the key restores the connection', async () => {
    await connect(make());
    t += 30 * 60_000;
    const wrongKey = new SalesforceOAuth({ cfg: CFG, store, encryptionKey: 'b'.repeat(64), fetchImpl: async () => json(200, tokenBody()), now: () => t });
    await expect(wrongKey.accessToken(ACTOR)).rejects.toMatchObject({ status: 503 });
    expect(await wrongKey.isConnected(ACTOR)).toBe(true);
    handler = () => json(200, { access_token: 'AT9', instance_url: 'https://raypa.my.salesforce.com' });
    expect((await make().accessToken(ACTOR)).token).toBe('AT9');
  });
  it('refresh token rotation: the new refresh token replaces the old one', async () => {
    const oauth = make();
    await connect(oauth);
    t += 30 * 60_000;
    handler = () => json(200, { access_token: 'AT2', refresh_token: 'RT2', instance_url: 'https://raypa.my.salesforce.com' });
    await oauth.accessToken(ACTOR);
    t += 30 * 60_000;
    calls = [];
    handler = () => json(200, { access_token: 'AT3', instance_url: 'https://raypa.my.salesforce.com' });
    await oauth.accessToken(ACTOR);
    expect(calls.find((c) => c.body?.grant_type === 'refresh_token').body.refresh_token).toBe('RT2');
  });
  it('a refresh response without access_token is a 503, never a "Bearer undefined"', async () => {
    const oauth = make();
    await connect(oauth);
    t += 30 * 60_000;
    handler = () => json(200, { instance_url: 'https://raypa.my.salesforce.com' });
    await expect(oauth.accessToken(ACTOR)).rejects.toMatchObject({ status: 503 });
  });
  it('an invalid_grant for an old token does not delete a connection made in the meantime', async () => {
    const oauth = make();
    await connect(oauth);
    t += 30 * 60_000;
    handler = async () => {
      // while the refresh is in flight the user reconnects: a new refresh token is stored
      await db.query("update sf_oauth_tokens set refresh_enc = 'v1.new.row.token' where user_id = $1", [ACTOR.user]);
      return json(400, { error: 'invalid_grant' });
    };
    await expect(oauth.accessToken(ACTOR)).rejects.toMatchObject({ status: 401 });
    expect(await oauth.isConnected(ACTOR)).toBe(true);
  });
  it('a refresh that finishes after a disconnect does not bring the token back', async () => {
    const oauth = make();
    await connect(oauth);
    t += 30 * 60_000;
    let release;
    const gate = new Promise((r) => (release = r));
    handler = async (url) => {
      if (url.endsWith('/revoke')) return json(200, {});
      await gate;
      return json(200, { access_token: 'AT2', instance_url: 'https://raypa.my.salesforce.com' });
    };
    const pending = oauth.accessToken(ACTOR).catch((e) => e);
    await new Promise((r) => setTimeout(r, 20));
    await oauth.disconnect(ACTOR);
    release();
    expect(await pending).toMatchObject({ status: 401 });
    await expect(oauth.accessToken(ACTOR)).rejects.toMatchObject({ status: 401 });
  });
  it('disconnect revokes at Salesforce and deletes the local copy', async () => {
    const oauth = make();
    await connect(oauth);
    expect(await oauth.disconnect(ACTOR)).toBe(true);
    expect(calls.some((c) => c.url.endsWith('/revoke') && c.body.token === 'RT1')).toBe(true);
    expect(await oauth.isConnected(ACTOR)).toBe(false);
    expect(await oauth.disconnect(ACTOR)).toBe(false);
  });
});

describe('HttpSalesforce', () => {
  const client = (responses) => {
    const seen = [];
    const oauth = { accessToken: async () => ({ token: 'AT', instanceUrl: 'https://raypa.my.salesforce.com' }), invalidate: () => seen.push('invalidate') };
    const fetchImpl = async (url, init) => {
      seen.push({ url: String(url), auth: init.headers.authorization });
      const r = responses.shift();
      if (r instanceof Error) throw r;
      return r;
    };
    return { c: new HttpSalesforce({ oauth, fetchImpl, apiVersion: '63.0' }), seen };
  };
  it('queries as the user, with the API version and a bearer token', async () => {
    const { c, seen } = client([json(200, { totalSize: 1, records: [{ Id: 'x' }] })]);
    expect(await c.query(ACTOR, 'SELECT Id FROM Case LIMIT 1')).toEqual({ total: 1, records: [{ Id: 'x' }] });
    expect(seen[0].url).toBe('https://raypa.my.salesforce.com/services/data/v63.0/query?q=SELECT+Id+FROM+Case+LIMIT+1');
    expect(seen[0].auth).toBe('Bearer AT');
  });
  it('a rejected token is refreshed once, and a second rejection asks to reconnect', async () => {
    const ok = client([json(401, {}), json(200, { records: [] })]);
    expect(await ok.c.query(ACTOR, 'x')).toEqual({ total: 0, records: [] });
    expect(ok.seen).toContain('invalidate');
    const bad = client([json(401, {}), json(401, {})]);
    await expect(bad.c.query(ACTOR, 'x')).rejects.toMatchObject({ status: 401 });
  });
  it('maps errors to short Spanish messages and never passes the Salesforce body on', async () => {
    for (const [status, re] of [[403, /No tienes acceso/], [404, /No existe/], [429, /limitando/], [500, /no responde/], [400, /no ha podido/]]) {
      const { c } = client([json(status, [{ message: 'SELECT secret FROM Case WHERE Name = Marta', errorCode: 'MALFORMED_QUERY' }])]);
      const err = await c.query(ACTOR, 'x').catch((e) => e);
      expect(err).toBeInstanceOf(SalesforceError);
      expect(err.message).toMatch(re);
      expect(err.message).not.toMatch(/Marta|SELECT/);
    }
    const { c } = client([new Error('ECONNRESET')]);
    await expect(c.query(ACTOR, 'x')).rejects.toMatchObject({ status: 503 });
  });
  it('the data methods say they are not configured yet (501) instead of inventing data', async () => {
    const { c } = client([]);
    for (const m of ['getCaseContext', 'getCaseEmails', 'getStageAssistant', 'getStageHistory', 'getAssetHistory', 'searchCases', 'listMyQueue', 'findContactsAndAssets']) {
      expect(() => c[m](ACTOR, {})).toThrow(/todavía no está configurada/);
    }
  });
});

describe('SalesforceOAuth: states and callbacks', () => {
  it('two simultaneous callbacks with the same state: only one wins', async () => {
    const oauth = make();
    const url = new URL(await oauth.startUrl(ACTOR));
    const state = url.searchParams.get('state');
    const results = await Promise.allSettled([oauth.handleCallback({ code: 'C1', state }), oauth.handleCallback({ code: 'C2', state })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
  it('a token of another org is refused and that exact token is revoked', async () => {
    const oauth = make();
    handler = (url) => (url.endsWith('/revoke') ? json(200, {}) : json(200, tokenBody({ refresh_token: 'RT-OTHER', id: `https://login.salesforce.com/id/00Dzz0000000009/${ACTOR.user}` })));
    await expect(connect(oauth)).rejects.toBeInstanceOf(OAuthError);
    expect(calls.some((c) => c.url.endsWith('/revoke') && c.body.token === 'RT-OTHER')).toBe(true);
    expect(await oauth.isConnected(ACTOR)).toBe(false);
  });
  it('a user keeps at most 3 pending authorizations; the oldest are dropped', async () => {
    const oauth = make();
    const states = [];
    for (let i = 0; i < 5; i++) {
      states.push(new URL(await oauth.startUrl(ACTOR)).searchParams.get('state'));
      t += 1000;
      await new Promise((r) => setTimeout(r, 5));
    }
    const { rows } = await db.query('select count(*)::int as n from sf_oauth_states');
    expect(rows[0].n).toBeLessThanOrEqual(3);
    await expect(oauth.handleCallback({ code: 'C', state: states[4] })).resolves.toEqual(ACTOR);
  });
});
