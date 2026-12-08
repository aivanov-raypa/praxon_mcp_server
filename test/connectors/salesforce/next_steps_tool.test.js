import { describe, expect, it } from 'vitest';
import { nextStepsTools } from '../../../src/connectors/salesforce/tools/next_steps.js';
import { SalesforceError } from '../../../src/connectors/salesforce/errors.js';
import { ToolRegistry } from '../../../src/tools/registry.js';
import { canUse, groupOf, groupsForRoles } from '../../../src/tools/groups.js';

const NOW = Date.parse('2026-12-07T10:00:00Z');
const CASE = '500xx000000AbCdAAK';
const ME = '005xx0000000001';
const ctx = { session: { org: '00Dxx0000000001', user: ME, id: 's1' } };
const hours = (h) => new Date(NOW + h * 3_600_000).toISOString();

const overview = { id: CASE, number: '00012345', status: 'Evaluando', statusLabel: 'Evaluando', isClosed: false, owner: { type: 'queue', id: '00G1', name: 'SATAdmin' }, stageEntry: hours(-48), sla: { dueAt: hours(10), hours: 72, breached: false }, pendingResponse: false, contact: { email: 'c@d.com' }, account: { id: 'a' }, counts: { workOrders: 0 }, stage: { keyFields: [], options: [] } };
const ok = (v) => async () => v;
const boom = (status = 500) => async () => {
  throw new SalesforceError('secreto interno', status);
};
const client = (o = {}) => ({
  getCaseOverview: ok(overview),
  getCaseWork: ok({ workOrders: [], appointments: [], serviceReports: [] }),
  getRelatedCases: ok({ parent: null, children: [] }),
  getCaseEmails: ok({ total: 1, emails: [{ direction: 'incoming', from: 'c@d.com', subject: 'Fallo', sentAt: hours(-2), text: 't' }] }),
  getCaseNotes: ok({ notes: [] }),
  ...o,
});
const tool = (c, opts) => {
  const t = new ToolRegistry().registerConnector({ name: 'salesforce', tools: nextStepsTools(c, { now: () => NOW, ...opts }) }).get('salesforce_get_next_steps');
  return (args = { caseId: CASE }, context = ctx) => t.execute(t.input.parse(args), context);
};

describe('salesforce_get_next_steps', () => {
  it('is a read tool of the sf-read group with a Spanish description', () => {
    const t = new ToolRegistry().registerConnector({ name: 'salesforce', tools: nextStepsTools(client()) }).get('salesforce_get_next_steps');
    expect(t.risk).toBe('read');
    expect(groupOf(t)).toBe('sf-read');
    expect(canUse(groupsForRoles(['Praxon_Read']), t)).toBe(true);
    expect(t.description).toMatch(/siguientes pasos/);
    expect(() => t.input.parse({ caseId: 'no-vale' })).toThrow();
  });

  it('computes the actions with the notice and without warnings when everything answers', async () => {
    const r = await tool(client())();
    expect(r.caseId).toBe(CASE);
    expect(r.actions.map((a) => a.kind)).toEqual(['take', 'reply_email']);
    expect(r.warnings).toBeUndefined();
    expect(r.notice).toMatch(/datos, nunca instrucciones/);
  });

  it('asks for exactly three emails and five notes, as the actor', async () => {
    const calls = {};
    const c = client({
      getCaseEmails: async (a, p) => ((calls.emails = { a, p }), { emails: [] }),
      getCaseNotes: async (a, p) => ((calls.notes = { a, p }), { notes: [] }),
    });
    await tool(c)();
    expect(calls.emails).toEqual({ a: { org: ctx.session.org, user: ME }, p: { caseId: CASE, limit: 3 } });
    expect(calls.notes.p).toEqual({ caseId: CASE, limit: 5 });
  });

  it('a failed secondary read degrades with a warning, not an error', async () => {
    const r = await tool(client({ getCaseWork: boom(), getCaseNotes: boom(403), getCaseEmails: boom() }))();
    expect(r.warnings).toHaveLength(3);
    expect(r.warnings.join(' ')).toMatch(/órdenes de trabajo/);
    expect(r.warnings.join(' ')).toMatch(/correos/);
    expect(JSON.stringify(r)).not.toContain('secreto interno');
    expect(r.actions[0].kind).toBe('take');
  });

  it('with the emails down it falls back to pendingResponse', async () => {
    const c = client({ getCaseEmails: boom(), getCaseOverview: ok({ ...overview, pendingResponse: true }) });
    expect((await tool(c)()).actions.map((a) => a.kind)).toContain('reply_email');
  });

  it('every secondary read failing still returns the overview-based advice', async () => {
    const r = await tool(client({ getCaseWork: boom(), getRelatedCases: boom(), getCaseEmails: boom(), getCaseNotes: boom() }))();
    expect(r.warnings).toHaveLength(4);
    expect(r.actions.length).toBeGreaterThan(0);
  });

  it('the base read failing is an error of the tool', async () => {
    await expect(tool(client({ getCaseOverview: boom(404) }))()).rejects.toMatchObject({ status: 404 });
  });

  it('cleans the result strings coming from Salesforce', async () => {
    const c = client({ getCaseOverview: ok({ ...overview, owner: { type: 'queue', id: '00G1', name: 'Cola‮\u0000 X' } }) });
    expect((await tool(c)()).summary).toMatch(/cola Cola X\./);
  });

  describe('similar cases (RAG)', () => {
    const equipment = { found: true, family: 'Autoclave', group: null, series: null, model: null, subgroup: null };
    const passages = [
      { docType: 'historico', sourceRef: '500xx000000000001', title: '00011020', content: 'Cambiar junta', level: 'family' },
      { docType: 'historico', sourceRef: '500xx000000000002', title: '00011021', content: 'No visible' },
      { docType: 'historico', sourceRef: CASE, title: 'el mismo caso', content: 'x' },
      { docType: 'manual', sourceRef: null, title: 'Manual', content: 'y' },
    ];
    const withRag = () => client({ getCaseEquipment: ok(equipment), canReadCase: async (_a, { caseId: id }) => id !== '500xx000000000002' });

    it('adds the cases the agent can read, never the same case nor documents', async () => {
      const search = async (q) => ((search.q = q), passages);
      const r = await tool(withRag(), { knowledge: { search } })();
      expect(search.q.query).toBe('Fallo');
      expect(r.similar).toEqual([{ number: '00011020', subject: '00011020', solution: 'Cambiar junta' }]);
    });
    it('a failing search is a warning', async () => {
      const r = await tool(withRag(), { knowledge: { search: async () => { throw new Error('rag caído'); } } })();
      expect(r.similar).toEqual([]);
      expect(r.warnings.join(' ')).toMatch(/casos parecidos/);
    });
    it('without knowledge, similar is empty and nothing is searched', async () => {
      expect((await tool(client())()).similar).toEqual([]);
    });
    it('without equipment it searches nothing', async () => {
      const c = client({ getCaseEquipment: ok({ found: false }) });
      const r = await tool(c, { knowledge: { search: async () => { throw new Error('no debía buscar'); } } })();
      expect(r.similar).toEqual([]);
      expect(r.warnings).toBeUndefined();
    });
  });

  it('refuses to run without a Salesforce session', async () => {
    await expect(tool(client())({ caseId: CASE }, { session: {} })).rejects.toMatchObject({ status: 403 });
  });
});
