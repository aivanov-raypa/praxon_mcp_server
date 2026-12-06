import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAudit } from '../../src/audit/pg.js';
import { PgConversationStore } from '../../src/conversation/pg.js';
import { PgTicketStore } from '../../src/auth/ticket.js';
import { migrate } from '../../src/db/schema.js';

let db;
beforeAll(async () => {
  db = new PGlite();
  await migrate(db);
  await migrate(db); // idempotent
});
afterAll(() => db.close());

describe('PgAudit (append-only)', () => {
  it('stores and returns events, truncating the user text', async () => {
    const audit = new PgAudit(db, { textMax: 10 });
    await audit.record({ event: 'user_text', org: 'org1', user: 'u1', sessionId: 's1', text: 'x'.repeat(50) });
    await audit.record({ event: 'tool_call', org: 'org1', user: 'u1', tool: 'salesforce_get_case_context', cost: 0.01 });
    const all = await audit.tail({ limit: 10 });
    expect(all.map((e) => e.event)).toEqual(['tool_call', 'user_text']);
    expect(all[1]).toMatchObject({ org: 'org1', user: 'u1', textLength: 50 });
    expect(all[1].text.length).toBeLessThanOrEqual(11);
    expect(await audit.tail({ event: 'tool_call' })).toHaveLength(1);
    expect(await audit.tail({ texto: 'get_case' })).toHaveLength(1);
  });

  it('rejects UPDATE, DELETE and TRUNCATE', async () => {
    const audit = new PgAudit(db);
    await audit.record({ event: 'x' });
    await expect(db.query("update audit_events set event='y'")).rejects.toThrow(/append-only/);
    await expect(db.query('delete from audit_events')).rejects.toThrow(/append-only/);
    await expect(db.query('truncate audit_events')).rejects.toThrow(/append-only/);
  });

  it('record throws if it cannot write', async () => {
    const broken = new PgAudit({ query: async () => { throw new Error('caída'); } });
    await expect(broken.record({ event: 'x' })).rejects.toThrow('caída');
  });

  it('prune only deletes old data and is the only way to delete', async () => {
    const audit = new PgAudit(db);
    const before = (await audit.tail({ limit: 1000 })).length;
    await db.query("insert into audit_events (ts, event) values (now() - interval '200 days', 'viejo')");
    expect(await audit.prune(90)).toBe(1);
    expect((await audit.tail({ limit: 1000 })).length).toBe(before);
    expect(await audit.prune(0)).toBe(0);
    // floor: even with EXECUTE nobody can wipe the recent audit by asking for a short retention
    await db.query("insert into audit_events (ts, event) values (now() - interval '40 days', 'reciente')");
    expect(await audit.prune(1)).toBe(0);
    expect(await audit.prune(29)).toBe(0);
    expect((await audit.tail({ limit: 1000 })).some((e) => e.event === 'reciente')).toBe(true);
    await expect(db.query('delete from audit_events')).rejects.toThrow(/append-only/); // the prune permission is not left open
  });
});

describe('PgConversationStore', () => {
  it('isolates by org and user, stores and forgets', async () => {
    const c = new PgConversationStore(db);
    const a = { org: 'o1', user: 'ana', sessionId: 's-1' };
    await c.save(a, [{ role: 'user', content: 'hola' }]);
    expect(await c.load(a)).toEqual([{ role: 'user', content: 'hola' }]);
    expect(await c.load({ ...a, user: 'beto' })).toEqual([]);
    expect(await c.load({ ...a, org: 'o2' })).toEqual([]);
    await c.save(a, [{ role: 'user', content: 'otra' }]);
    expect(await c.load(a)).toEqual([{ role: 'user', content: 'otra' }]);
    expect(await c.forget({ org: 'o1', user: 'ana' })).toBe(1);
    expect(await c.load(a)).toEqual([]);
  });

  it('prune deletes inactive conversations', async () => {
    const c = new PgConversationStore(db);
    await c.save({ org: 'o', user: 'u', sessionId: 'viejo' }, [{ role: 'user', content: 'x' }]);
    await db.query("update conversations set updated_at = now() - interval '40 days' where session_id='viejo'");
    expect(await c.prune(30)).toBe(1);
  });
});

describe('PgTicketStore', () => {
  it('only lets a ticket be spent once', async () => {
    const s = new PgTicketStore(db);
    const exp = Math.floor(Date.now() / 1000) + 60;
    expect(await s.consume('jti-aaaaaaaaaaaaaaaa', exp)).toBe(true);
    expect(await s.consume('jti-aaaaaaaaaaaaaaaa', exp)).toBe(false);
  });
});
