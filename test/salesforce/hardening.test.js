import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAudit } from '../../src/audit/pg.js';
import { PgConversationStore } from '../../src/conversation/pg.js';
import { migrate } from '../../src/db/schema.js';
import { safeJson } from '../../src/db/json.js';
import { ownerKey } from '../../src/engine/identity.js';
import { BudgetGuard, GuardedModel } from '../../src/safety/budget.js';
import { SessionStore, appendUserText, trimHistory } from '../../src/engine/session.js';

let db;
beforeAll(async () => {
  db = new PGlite();
  await migrate(db);
});
afterAll(() => db.close());

describe('text that used to break jsonb', () => {
  it('NUL and split emojis do not make auditing or saving fail', async () => {
    const audit = new PgAudit(db, { textMax: 5 });
    await audit.record({ event: 'user_text', text: 'hola\u0000x' });
    await audit.record({ event: 'user_text', text: 'ab😀😀cd' }); // the truncation splits an emoji
    await audit.record({ event: 'user_text', text: 'abcd😀' });
    expect((await audit.tail({ event: 'user_text' })).length).toBe(3);
    const c = new PgConversationStore(db);
    const k = { org: 'o', user: 'u', sessionId: 'nul-test' };
    await c.save(k, [{ role: 'user', content: 'a\u0000b\ud83d' }]);
    expect(await c.load(k)).toEqual([{ role: 'user', content: 'ab�' }]);
    expect(safeJson({ a: 'x\u0000y' })).toBe('{"a":"xy"}');
  });

  it('when saving it never starts at an orphan tool result', async () => {
    const c = new PgConversationStore(db, { maxMessages: 4 });
    const k = { org: 'o', user: 'u2', sessionId: 'huerfano-1' };
    const h = [];
    for (let i = 0; i < 6; i++) h.push({ role: 'user', content: `p${i}` }, { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'x', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'r' }] }, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
    await c.save(k, h);
    const saved = await c.load(k);
    expect(saved[0]).toMatchObject({ role: 'user', content: expect.any(String) });
  });
});

describe('data owner (ownerKey)', () => {
  it('with org it uses sf:org:user; without org it keeps the usual email', () => {
    expect(ownerKey({ org: '00Da', user: '005x', key: 'sf:00Da:005x', email: 'a@b.c' })).toBe('sf:00Da:005x');
    expect(ownerKey({ org: '00Da', user: '005x' })).toBe('sf:00Da:005x'); // without key: never shared
    expect(ownerKey({ org: '00Da', user: '005x', key: 'sf:00Da:005x' })).not.toBe(ownerKey({ org: '00Db', user: '005x', key: 'sf:00Db:005x' }));
    expect(ownerKey({ email: 'a@b.c', user: 'ana' })).toBe('a@b.c');
    expect(ownerKey({ user: 'ana' })).toBe('ana');
    expect(ownerKey(null)).toBe('desconocido');
  });

  it('SessionStore separates two people with the same sessionId and counts per owner', () => {
    const s = new SessionStore();
    const a = s.get('sesion-igual-1', '005x', 'sf:00Da:005x');
    const b = s.get('sesion-igual-1', '005x', 'sf:00Db:005x');
    expect(a).not.toBe(b);
    expect(s.countFor('sf:00Da:005x')).toBe(1);
    expect(s.has('sesion-igual-1', 'sf:00Da:005x')).toBe(true);
    expect(s.has('otra-cosa-12', 'sf:00Da:005x')).toBe(false);
    expect(s.forget('sf:00Da:005x')).toBe(1);
  });
});

describe('per-person limit on the model', () => {
  const guard = () => new BudgetGuard({ tracker: { todayTokens: () => ({}) }, config: { BUDGET_USER_MAX_CALLS_PER_MIN: 1, BUDGET_USER_MAX_CALLS_PER_HOUR: 0, BUDGET_USER_MAX_CALLS_PER_DAY: 0 } });
  const model = { async *stream() { yield { type: 'message', content: [], stopReason: 'end_turn' }; } };
  const run = async (m, args) => { for await (const _ of m.stream(args)); };

  it('applies to the conversation of each person, not to background tasks or ownerless calls', async () => {
    const m = new GuardedModel(model, guard());
    await run(m, { owner: 'ana' });
    await expect(run(m, { owner: 'ana' })).rejects.toThrow(/muy rápido/);
    await run(m, { owner: 'beto' });
    await run(m, { owner: 'ana', uso: 'revision' });
    await run(m, { owner: 'ana', uso: 'resumen' });
    await run(m, {});
  });
});

describe('bounded history', () => {
  it('a merged message and the total history have a cap', () => {
    const h = [{ role: 'user', content: 'a' }];
    for (let i = 0; i < 50; i++) appendUserText(h, 'x'.repeat(2000));
    expect(h).toHaveLength(1);
    expect(h[0].content.length).toBeLessThanOrEqual(8000);
    const big = [];
    for (let i = 0; i < 100; i++) big.push({ role: 'user', content: 'u'.repeat(5000) }, { role: 'assistant', content: [{ type: 'text', text: 'a'.repeat(5000) }] });
    trimHistory(big, 1000);
    expect(JSON.stringify(big).length).toBeLessThanOrEqual(200_000);
    expect(big[0].role).toBe('user');
  });
});
