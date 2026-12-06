import { describe, expect, it } from 'vitest';
import { cut, stripUnsafe } from '../../../src/connectors/salesforce/text.js';
import { clip, sanitize, withNotice, NOTICE } from '../../../src/connectors/salesforce/tools/shared.js';
import { soqlLike, soqlString } from '../../../src/connectors/salesforce/soql.js';
import { FakeSalesforce } from '../../../src/connectors/salesforce/fake.js';

const actor = { org: '00D000000000001', user: '005000000000001AAA' };

describe('salesforce text cleaning', () => {
  it('removes control, zero-width, bidi, Unicode tag and separator characters', () => {
    const dirty = 'hola\u{E0049}\u{E0067}​‮ x y\u0000z';
    const clean = stripUnsafe(dirty);
    expect(clean).toBe('hola     x y z'.replace(/ {5}/, '     '));
    expect(/[\p{Cf}\p{Cc}\p{Zl}]/u.test(clean)).toBe(false);
  });
  it('keeps new lines and tabs only when asked', () => {
    expect(stripUnsafe('a\nb\tc')).toBe('a b c');
    expect(stripUnsafe('a\nb\tc', { keepLines: true })).toBe('a\nb\tc');
  });
  it('never leaves half an emoji when cutting', () => {
    const text = 'a'.repeat(1498) + '😀tail';
    expect(clip(text, 1500).isWellFormed()).toBe(true);
    expect(cut('a'.repeat(99) + '😀', 100).isWellFormed()).toBe(true);
    expect(soqlString('a'.repeat(99) + '😀').isWellFormed()).toBe(true);
    expect(soqlLike('a'.repeat(79) + '😀').isWellFormed()).toBe(true);
  });
  it('sanitize cleans every string, applies the per-field cap and puts the notice last', () => {
    const r = withNotice({ subject: 'x‮'.repeat(400), description: 'd'.repeat(2000), nested: [{ text: 'ok​' }] }, { description: 1500 });
    expect(r.subject.length).toBeLessThanOrEqual(300);
    expect(r.description.length).toBe(1500);
    expect(r.nested[0].text).toBe('ok ');
    expect(Object.keys(r).at(-1)).toBe('notice');
    expect(r.notice).toBe(NOTICE);
    expect(sanitize(5)).toBe(5);
  });
});

describe('fake Salesforce behaviour the real client must keep', () => {
  const sf = new FakeSalesforce({ now: () => Date.parse('2026-12-06T12:00:00Z') });
  it('rejects a whitespace-only search instead of matching everything', async () => {
    await expect(sf.searchCases(actor, { text: '   ', limit: 5 })).rejects.toThrow(/vacío/);
    await expect(sf.findContactsAndAssets(actor, { text: ' ', limit: 3 })).rejects.toThrow(/vacío/);
  });
  it('accepts the 15-character form of an id', async () => {
    const [{ id }] = (await sf.searchCases(actor, { text: '00012301', limit: 1 })).cases;
    expect((await sf.getCaseContext(actor, { caseId: id.slice(0, 15) })).number).toBe('00012301');
  });
  it('a closed case does not keep counting days in its last stage', async () => {
    const { cases } = await sf.searchCases(actor, { text: '00012250', limit: 1 });
    const { stages } = await sf.getStageHistory(actor, { caseId: cases[0].id });
    expect(stages.at(-1)).toMatchObject({ stage: 'Cerrado', leftAt: null, days: 0 });
  });
  it('searches by text and status together, newest first, within the limit', async () => {
    const closed = await sf.searchCases(actor, { text: 'calibración', status: 'cerrado', limit: 5 });
    expect(closed.cases.map((c) => c.number)).toEqual(['00012250']);
    const all = await sf.searchCases(actor, { text: 'autoclave', limit: 1 });
    expect(all.cases).toHaveLength(1);
    expect(all.total).toBeGreaterThanOrEqual(1);
  });
});
