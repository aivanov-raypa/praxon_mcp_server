import { describe, expect, it } from 'vitest';
import { AlertService, withAlerts } from '../../src/alerts/alerts.js';
import { Heartbeat } from '../../src/alerts/heartbeat.js';
import { loadConfig } from '../../src/config.js';

const setup = (opts = {}) => {
  const sent = [];
  let t = 1_000_000;
  const alerts = new AlertService({ mailer: { send: async (m) => sent.push(m) }, to: ['cto@raypa.example'], now: () => t, ...opts });
  return { alerts, sent, advance: (min) => (t += min * 60_000) };
};
const flush = () => new Promise((r) => setImmediate(r));

describe('AlertService', () => {
  it('a flood during the cooldown does not make the work grow with the number of events', async () => {
    const { alerts, sent } = setup();
    const started = Date.now();
    for (let i = 0; i < 30_000; i++) alerts.observe({ event: 'ticket_rejected', reason: 'signature', remote: '198.51.100.7' });
    await flush();
    expect(Date.now() - started).toBeLessThan(1500); // it took seconds when the list of hits grew without limit
    expect(sent.filter((m) => m.subject.includes('firma falsa'))).toHaveLength(1); // one alert for the rule, the rest skipped by the cooldown
  });

  it('stays quiet below the threshold and alerts once it is reached', async () => {
    const { alerts, sent } = setup();
    for (let i = 0; i < 9; i++) alerts.observe({ event: 'ticket_rejected', reason: 'signature', remote: '198.51.100.7' });
    await flush();
    expect(sent).toHaveLength(0);
    alerts.observe({ event: 'ticket_rejected', reason: 'signature', remote: '198.51.100.7' });
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe('[Praxon] Tickets de Salesforce con firma falsa');
    expect(sent[0].to).toBe('cto@raypa.example');
    expect(sent[0].text).toContain('10 eventos en 10 minutos');
  });
  it('events outside the window do not add up', async () => {
    const { alerts, sent, advance } = setup();
    for (let i = 0; i < 6; i++) alerts.observe({ event: 'admin_login_failed' });
    advance(11);
    for (let i = 0; i < 4; i++) alerts.observe({ event: 'admin_login_failed' });
    await flush();
    expect(sent).toHaveLength(1); // only the first burst (5 inside the window) alerted
  });
  it('a rule that already alerted stays quiet during the cooldown and reports what it skipped', async () => {
    const { alerts, sent, advance } = setup({ cooldownMinutes: 30 });
    alerts.observe({ event: 'connection_flood', user: 'u1' });
    alerts.observe({ event: 'connection_flood', user: 'u1' });
    alerts.observe({ event: 'connection_flood', user: 'u1' });
    await flush();
    expect(sent).toHaveLength(1);
    advance(31);
    alerts.observe({ event: 'connection_flood', user: 'u1' });
    await flush();
    expect(sent).toHaveLength(2);
    expect(sent[1].text).toContain('omitido 2 avisos');
  });
  it('administrators and pause changes alert every time, with no cooldown', async () => {
    const { alerts, sent } = setup();
    alerts.observe({ event: 'admin_created', user: 'a@b.c' });
    alerts.observe({ event: 'admin_created', user: 'd@e.f' });
    alerts.observe({ event: 'pause_on' });
    await flush();
    expect(sent).toHaveLength(3);
  });
  it('the email carries only whitelisted fields, never texts or results', async () => {
    const { alerts, sent } = setup();
    alerts.observe({ event: 'admin_created', user: 'a@b.c', text: 'secreto del cliente', result: 'correo privado', args: { q: 'x' } });
    await flush();
    expect(sent[0].text).not.toMatch(/secreto|privado|args/);
    expect(sent[0].text).toContain('admin_created');
  });
  it('never throws and does nothing when disabled or when the mail fails', async () => {
    const off = new AlertService({ mailer: null, to: [] });
    expect(off.enabled).toBe(false);
    expect(() => off.observe({ event: 'pause_on' })).not.toThrow();
    const failing = new AlertService({ mailer: { send: async () => { throw new Error('smtp caído'); } }, to: ['a@b.c'] });
    expect(() => failing.observe({ event: 'pause_on' })).not.toThrow();
    await flush();
  });
  it('a repeating notice (start) goes out once per cooldown', async () => {
    const { alerts, sent, advance } = setup();
    await alerts.notice('start', 'arrancado', 'x');
    await alerts.notice('start', 'arrancado', 'x');
    expect(sent).toHaveLength(1);
    advance(31);
    await alerts.notice('start', 'arrancado', 'x');
    expect(sent).toHaveLength(2);
  });
});

describe('withAlerts', () => {
  it('observes written events and keeps the rest of the audit interface', async () => {
    const { alerts, sent } = setup();
    const written = [];
    const audit = withAlerts({ record: async (e) => written.push(e), tail: async () => ['t'] }, alerts);
    await audit.record({ event: 'pause_on' });
    await flush();
    expect(written[0]).toEqual({ event: 'pause_on' });
    expect(written[1]).toMatchObject({ event: 'alert_raised', rule: 'pause', emailed: true, last: { event: 'pause_on' } }); // what the console's bell reads
    expect(written).toHaveLength(2);
    expect(sent).toHaveLength(1);
    expect(await audit.tail()).toEqual(['t']);
  });
  it('a failed write alerts (once) and still throws, so writes are refused as before', async () => {
    const { alerts, sent } = setup();
    const audit = withAlerts({ record: async () => { throw new Error('db caída'); } }, alerts);
    await expect(audit.record({ event: 'x' })).rejects.toThrow('db caída');
    await expect(audit.record({ event: 'x' })).rejects.toThrow('db caída');
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain('auditoría');
  });
  it('without email the alert is still recorded for the bell, and no email is attempted', async () => {
    const written = [];
    const audit = withAlerts({ record: async (e) => written.push(e), tail: async () => ['t'] }, new AlertService({ mailer: null, to: [] }));
    await audit.record({ event: 'pause_on' });
    await flush();
    expect(written.at(-1)).toMatchObject({ event: 'alert_raised', rule: 'pause', emailed: false });
    expect(await audit.tail()).toEqual(['t']);
  });
  it('a recorded alert is never evaluated again (no loop)', async () => {
    const { alerts } = setup();
    const written = [];
    const audit = withAlerts({ record: async (e) => written.push(e) }, alerts);
    await audit.record({ event: 'pause_on' });
    await flush();
    await flush();
    expect(written.filter((e) => e.event === 'alert_raised')).toHaveLength(1);
  });
  it('exposes the rules and how many addresses get the email, never the addresses', () => {
    const { alerts } = setup();
    expect(alerts.rules.find((r) => r.id === 'pause')).toMatchObject({ title: expect.any(String), count: 1 });
    expect(alerts.recipients).toBe(1);
    expect(JSON.stringify(alerts.rules)).not.toContain('@');
  });
});

describe('Heartbeat', () => {
  it('pings only when the health check passes', async () => {
    const urls = [];
    let healthy = true;
    const hb = new Heartbeat({ url: 'https://hc.example/abc', check: async () => { if (!healthy) throw new Error('db'); }, fetchImpl: async (u) => (urls.push(u), { ok: true }) });
    expect(await hb.beat()).toBe(true);
    healthy = false;
    expect(await hb.beat()).toBe(false);
    expect(urls).toEqual(['https://hc.example/abc']);
  });
  it('a network failure is not an exception', async () => {
    const hb = new Heartbeat({ url: 'https://hc.example/abc', fetchImpl: async () => { throw new Error('sin red'); } });
    expect(await hb.beat()).toBe(false);
  });
});

describe('alert configuration', () => {
  const base = { PRAXON_TOKEN: 'token-de-pruebas-1234' };
  it('ALERT_EMAIL_TO needs the SMTP variables', () => {
    expect(() => loadConfig({ ...base, ALERT_EMAIL_TO: 'a@b.c' })).toThrow(/EMAIL_SMTP/);
    const c = loadConfig({ ...base, ALERT_EMAIL_TO: 'a@b.c, d@e.f', EMAIL_SMTP: 'smtp.x.com', EMAIL_USER: 'u', EMAIL_PASS: 'p' });
    expect(c.ALERT_EMAIL_TO).toEqual(['a@b.c', 'd@e.f']);
    expect(loadConfig(base).ALERT_EMAIL_TO).toEqual([]);
  });
});

describe('OAuth alerts and audit wrapper', () => {
  it('repeated Salesforce connection failures alert, and an account mismatch alerts at once', async () => {
    const { alerts, sent } = setup();
    alerts.observe({ event: 'sf_oauth_failed', reason: 'la cuenta autorizada no es la del usuario', remote: '198.51.100.7' });
    await flush();
    expect(sent.map((m) => m.subject)).toEqual([expect.stringContaining('otra cuenta')]);
    for (let i = 0; i < 5; i++) alerts.observe({ event: 'sf_oauth_failed', reason: 'state desconocido o caducado', remote: '198.51.100.7' });
    await flush();
    expect(sent.map((m) => m.subject)).toContainEqual(expect.stringContaining('Fallos repetidos'));
  });
  it('a rule that throws is not reported as an audit failure and does not break the write', async () => {
    const { alerts, sent } = setup();
    alerts.observe = () => {
      throw new Error('rule bug');
    };
    const recorded = [];
    const audit = withAlerts({ record: async (e) => recorded.push(e) }, alerts);
    await expect(audit.record({ event: 'x' })).resolves.toBeDefined();
    await flush();
    expect(recorded).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });
});
