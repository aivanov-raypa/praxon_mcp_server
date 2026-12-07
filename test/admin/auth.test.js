import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminAuth, AdminAuthError } from '../../src/admin/auth.js';
import { PgAdminStore } from '../../src/admin/store.js';
import { hotp } from '../../src/admin/totp.js';
import { migrate } from '../../src/db/schema.js';

const KEY = 'ab'.repeat(32);
const PASSWORD = 'a very long password 123';
let db;
let clock;
let events;
let auth;
let admin;

const code = (offset = 0) => hotp(admin.secret, Math.floor(clock / 30_000) + offset);

beforeAll(async () => {
  db = new PGlite();
  await migrate(db);
});
afterAll(() => db.close());

beforeEach(async () => {
  await db.query('delete from admin_sessions');
  await db.query('delete from admins');
  clock = Date.now();
  events = [];
  auth = new AdminAuth({ store: new PgAdminStore(db), audit: { record: async (e) => events.push(e) }, encryptionKey: KEY, now: () => clock, maxFailures: 3 });
  admin = await auth.createAdmin({ email: 'Ana@Raypa.com', password: PASSWORD });
});

const attempt = (over = {}) => auth.login({ email: 'ana@raypa.com', password: PASSWORD, code: code(), ip: '1.1.1.1', ...over });

describe('administrator creation', () => {
  it('normalizes the email, validates the input and never allows more than 10 admins', async () => {
    expect(admin.email).toBe('ana@raypa.com');
    expect(admin.otpauth).toContain('otpauth://totp/');
    await expect(auth.createAdmin({ email: 'bad', password: PASSWORD })).rejects.toThrow('invalid email');
    await expect(auth.createAdmin({ email: 'b@raypa.com', password: 'short' })).rejects.toThrow('at least');
    for (let i = 1; i < 10; i++) await auth.createAdmin({ email: `b${i}@raypa.com`, password: PASSWORD });
    await expect(auth.createAdmin({ email: 'c@raypa.com', password: PASSWORD })).rejects.toThrow('at most 10');
  });
  it('requires a 256-bit hex key', () => {
    expect(() => new AdminAuth({ store: {}, audit: {}, encryptionKey: 'short' })).toThrow('ADMIN_ENCRYPTION_KEY');
  });
});

describe('login', () => {
  it('opens a session with password and code, and audits it', async () => {
    const s = await attempt();
    expect(s.token.length).toBeGreaterThan(30);
    expect(events.at(-1)).toMatchObject({ event: 'admin_login', admin: 'ana@raypa.com' });
    expect(await auth.session(s.token)).toMatchObject({ email: 'ana@raypa.com', csrf: s.csrf });
  });
  it('stores only a hash of the session token', async () => {
    const s = await attempt();
    const { rows } = await db.query('select token_hash from admin_sessions');
    expect(rows[0].token_hash).not.toBe(s.token);
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
  it.each([
    ['wrong password', { password: 'wrong password here' }],
    ['wrong code', { code: '000000' }],
    ['unknown account', { email: 'nobody@raypa.com' }],
  ])('rejects %s with the same generic error', async (_n, over) => {
    await expect(attempt(over)).rejects.toMatchObject({ message: 'Credenciales no válidas.', status: 401 });
  });
  it('rejects a code that was already used (replay)', async () => {
    await attempt();
    await expect(attempt()).rejects.toBeInstanceOf(AdminAuthError);
    await expect(attempt({ code: code(1) })).resolves.toBeTruthy(); // a later step is fine
  });
  it('locks the account after repeated failures, even with the right credentials', async () => {
    for (let i = 0; i < 3; i++) await attempt({ password: 'wrong password here' }).catch(() => {});
    await expect(attempt({ code: code(1) })).rejects.toBeInstanceOf(AdminAuthError);
    expect(events.some((e) => e.reason === 'account locked')).toBe(true);
    clock += 16 * 60_000;
    await expect(attempt({ code: code() })).resolves.toBeTruthy();
  });
  it('restarts the failure count once a lock has expired (one stray attempt does not re-lock)', async () => {
    for (let i = 0; i < 3; i++) await attempt({ password: 'wrong password here' }).catch(() => {});
    clock += 16 * 60_000;
    await attempt({ password: 'wrong password here' }).catch(() => {});
    const { rows } = await db.query('select failed_count, locked_until from admins');
    expect(rows[0].failed_count).toBe(1);
    expect(rows[0].locked_until).toBeNull();
  });
  it('blocks an IP that fails too much', async () => {
    const a = new AdminAuth({ store: new PgAdminStore(db), audit: { record: async () => {} }, encryptionKey: KEY, now: () => clock, ipMax: 2 });
    for (let i = 0; i < 2; i++) await a.login({ email: 'x@raypa.com', password: 'whatever whatever', code: '000000', ip: '9.9.9.9' }).catch(() => {});
    await expect(a.login({ email: 'x@raypa.com', password: 'x', code: '1', ip: '9.9.9.9' })).rejects.toMatchObject({ status: 429 });
  });
  it('never audits the password or the code', async () => {
    await attempt({ password: 'wrong password here', code: '123456' }).catch(() => {});
    const text = JSON.stringify(events);
    expect(text).not.toContain('wrong password here');
    expect(text).not.toContain('123456');
  });
});

describe('sessions', () => {
  it('expires by absolute time and by inactivity', async () => {
    let s = await attempt();
    clock += 16 * 60_000;
    expect(await auth.session(s.token)).toBeNull(); // idle (15 min)
    s = await attempt({ code: code(1) });
    for (let i = 0; i < 5; i++) {
      clock += 14 * 60_000;
      if (i < 4) expect(await auth.session(s.token)).not.toBeNull();
    }
    expect(await auth.session(s.token)).toBeNull(); // absolute (60 min)
  });
  it('rejects malformed tokens and logs out', async () => {
    expect(await auth.session(undefined)).toBeNull();
    expect(await auth.session('x')).toBeNull();
    const s = await attempt();
    const session = await auth.session(s.token);
    await auth.logout(s.token, session);
    expect(await auth.session(s.token)).toBeNull();
    expect(events.at(-1).event).toBe('admin_logout');
  });
  it('checks the CSRF token', async () => {
    const s = await attempt();
    const session = await auth.session(s.token);
    expect(auth.csrfOk(session, s.csrf)).toBe(true);
    expect(auth.csrfOk(session, 'nope')).toBe(false);
    expect(auth.csrfOk(session, undefined)).toBe(false);
    expect(auth.csrfOk(null, s.csrf)).toBe(false);
  });
});

describe('second factor by email', () => {
  let sent;
  let mail;
  const mailer = { send: async (m) => sent.push(m) };
  const codeFrom = () => sent.at(-1).text.match(/\b(\d{6})\b/)[1];
  const flush = () => new Promise((r) => setTimeout(r, 20));

  beforeEach(async () => {
    sent = [];
    mail = new AdminAuth({ store: new PgAdminStore(db), audit: { record: async (e) => events.push(e) }, encryptionKey: KEY, mailer, secondFactor: 'email', now: () => clock, maxFailures: 3 });
    await db.query('delete from admin_challenges');
    await db.query('delete from admins');
    await mail.createAdmin({ email: 'ana@raypa.com', password: PASSWORD });
  });
  const start = (over = {}) => mail.startLogin({ email: 'ana@raypa.com', password: PASSWORD, ip: '2.2.2.2', ...over });

  it('creates admins without an authenticator secret', async () => {
    const { rows } = await db.query('select totp_secret_enc from admins');
    expect(rows[0].totp_secret_enc).toBeNull();
  });
  it('emails a 6-digit code after the password and opens the session with it', async () => {
    const { challenge } = await start();
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('ana@raypa.com');
    const s = await mail.finishLogin({ challenge, code: codeFrom(), ip: '2.2.2.2' });
    expect(await mail.session(s.token)).toMatchObject({ email: 'ana@raypa.com' });
    expect(events.map((e) => e.event)).toContain('admin_code_sent');
  });
  it('answers the same for a wrong password or an unknown account and sends nothing', async () => {
    const good = await start();
    await flush();
    sent.length = 0;
    const bad = await start({ password: 'wrong password here' });
    const unknown = await start({ email: 'nobody@raypa.com' });
    await flush();
    expect(sent).toHaveLength(0);
    expect(Object.keys(bad)).toEqual(Object.keys(good));
    expect(Object.keys(unknown)).toEqual(Object.keys(good));
    await expect(mail.finishLogin({ challenge: bad.challenge, code: '123456' })).rejects.toBeInstanceOf(AdminAuthError);
  });
  it('the code is single use and bound to its challenge', async () => {
    const a = await start();
    await flush();
    const code = codeFrom();
    await mail.finishLogin({ challenge: a.challenge, code });
    await expect(mail.finishLogin({ challenge: a.challenge, code })).rejects.toBeInstanceOf(AdminAuthError);
    const b = await start();
    await flush();
    await expect(mail.finishLogin({ challenge: a.challenge, code: codeFrom() })).rejects.toBeInstanceOf(AdminAuthError);
    await expect(mail.finishLogin({ challenge: b.challenge, code: codeFrom() })).resolves.toBeTruthy();
  });
  it('a new request replaces the previous code', async () => {
    const a = await start();
    await flush();
    const first = codeFrom();
    const b = await start();
    await flush();
    await expect(mail.finishLogin({ challenge: a.challenge, code: first })).rejects.toBeInstanceOf(AdminAuthError);
    await expect(mail.finishLogin({ challenge: b.challenge, code: codeFrom() })).resolves.toBeTruthy();
  });
  it('expires after 5 minutes and after 5 wrong attempts (even with the right code afterwards)', async () => {
    const a = await start();
    await flush();
    clock += 6 * 60_000;
    await expect(mail.finishLogin({ challenge: a.challenge, code: codeFrom() })).rejects.toBeInstanceOf(AdminAuthError);
    const b = await new AdminAuth({ store: new PgAdminStore(db), audit: { record: async () => {} }, encryptionKey: KEY, mailer, secondFactor: 'email', now: () => clock, maxFailures: 99 });
    const c = await b.startLogin({ email: 'ana@raypa.com', password: PASSWORD });
    await flush();
    const right = codeFrom();
    for (let i = 0; i < 5; i++) await b.finishLogin({ challenge: c.challenge, code: '000000' }).catch(() => {});
    await expect(b.finishLogin({ challenge: c.challenge, code: right })).rejects.toBeInstanceOf(AdminAuthError);
  });
  it('a send failure is audited and does not change the response', async () => {
    const failing = new AdminAuth({ store: new PgAdminStore(db), audit: { record: async (e) => events.push(e) }, encryptionKey: KEY, mailer: { send: async () => { throw new Error('smtp down'); } }, secondFactor: 'email', now: () => clock });
    const out = await failing.startLogin({ email: 'ana@raypa.com', password: PASSWORD });
    await flush();
    expect(out.challenge).toBeTruthy();
    expect(events.at(-1)).toMatchObject({ event: 'admin_code_failed' });
  });
  it('caps the codes requested per hour', async () => {
    for (let i = 0; i < 7; i++) await start();
    await flush();
    expect(sent).toHaveLength(5);
  });
  it('requires the SMTP configuration', async () => {
    const nomail = new AdminAuth({ store: new PgAdminStore(db), audit: { record: async () => {} }, encryptionKey: KEY, secondFactor: 'email' });
    await expect(nomail.startLogin({ email: 'ana@raypa.com', password: PASSWORD })).rejects.toThrow('SMTP');
  });
});
