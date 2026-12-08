import { describe, it, expect } from 'vitest';
import { actorOf } from '../../../src/connectors/salesforce/tools/shared.js';
import { HttpSalesforce } from '../../../src/connectors/salesforce/http_client.js';

const ACTOR = { org: '00Dxx0000000001', user: '005xx0000000001' };
const CASE = '500xx0000000001AAA';
const ASSET = '02iXX0000000001AAA';

/** Client whose fetch answers from a function of the decoded SOQL (or the Apex path) and records every request. */
function client(answer) {
  const seen = [];
  const oauth = { accessToken: async () => ({ token: 'AT', instanceUrl: 'https://raypa.my.salesforce.com' }), invalidate: () => {} };
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    const q = u.searchParams.get('q');
    seen.push(q ?? u.pathname);
    const body = answer(q ?? u.pathname);
    return { ok: true, status: 200, json: async () => body };
  };
  return { c: new HttpSalesforce({ oauth, fetchImpl }), seen };
}
const rows = (records, totalSize = records.length) => ({ totalSize, records });
const days = (n) => new Date(Date.now() - n * 86_400_000).toISOString();

describe('actorOf', () => {
  it('a console administrator acts as admin:<email>; anyone else without an org is refused', () => {
    expect(actorOf({ session: { org: null, user: 'admin:ana@raypa.es' } })).toEqual({ org: 'admin', user: 'admin:ana@raypa.es' });
    expect(() => actorOf({ session: { org: null, user: 'Marta' } })).toThrow(/solo está disponible desde Salesforce/);
    expect(() => actorOf({ session: { org: null, user: null } })).toThrow(/solo está disponible/);
    expect(actorOf({ session: { org: '00Dxx0000000001', user: '005xx0000000001' } })).toEqual({ org: '00Dxx0000000001', user: '005xx0000000001' });
  });
});

describe('HttpSalesforce data methods', () => {
  it('getCaseContext joins the case, contact, asset and the email count', async () => {
    const { c, seen } = client((q) =>
      q.startsWith('SELECT COUNT()')
        ? rows([], 3)
        : rows([{ Id: CASE, CaseNumber: '00001', Subject: 'Fuga', Status: 'Diagnóstico', Priority: 'High', Origin: 'Email', Description: 'd', CreatedDate: days(4), LastModifiedDate: days(1), OwnerId: '00Gxx0000000001', Owner: { Name: 'SAT' }, Account: { Name: 'Clínica' }, Contact: { Id: '003', Name: 'Marta', Email: 'm@x.es', Phone: null }, Asset: { Id: ASSET, Name: 'Autoclave', SerialNumber: 'S1' } }]),
    );
    const r = await c.getCaseContext(ACTOR, { caseId: CASE });
    expect(r).toMatchObject({ number: '00001', stage: 'Diagnóstico', owner: { queue: 'SAT' }, account: 'Clínica', emailCount: 3, ageDays: 4, contact: { name: 'Marta', phone: null }, asset: { serialNumber: 'S1' } });
    expect(seen.some((q) => q.includes(`WHERE Id = '${CASE}'`))).toBe(true);
  });

  it('getCaseContext answers 404 when the user cannot see the case', async () => {
    const { c } = client(() => rows([]));
    await expect(c.getCaseContext(ACTOR, { caseId: CASE })).rejects.toMatchObject({ status: 404 });
  });

  it('rejects an id that is not a Salesforce id before querying', async () => {
    const { c, seen } = client(() => rows([]));
    await expect(c.getCaseContext(ACTOR, { caseId: "x' OR Id != '" })).rejects.toMatchObject({ status: 400 });
    expect(seen).toHaveLength(0);
  });

  it('getCaseEmails maps direction and orders newest first with a bounded limit', async () => {
    const { c, seen } = client((q) => (q.startsWith('SELECT COUNT()') ? rows([], 7) : rows([{ Id: 'e1', Incoming: true, FromAddress: 'a@x', ToAddress: 'b@y', Subject: 's', MessageDate: '2026-12-01T10:00:00Z', TextBody: 't' }, { Id: 'e2', Incoming: false, MessageDate: null }])));
    const r = await c.getCaseEmails(ACTOR, { caseId: CASE, limit: 5 });
    expect(r.total).toBe(7);
    expect(r.emails.map((e) => e.direction)).toEqual(['incoming', 'outgoing']);
    expect(r.emails[0].sentAt).toBe('2026-12-01');
    expect(seen.some((q) => q.includes('ORDER BY MessageDate DESC LIMIT 5'))).toBe(true);
  });

  it('getStageHistory computes days per stage and leaves the open stage without leftAt', async () => {
    const { c } = client(() => rows([{ Status__c: 'Nuevo', Entry_Date__c: days(10), Exit_Date__c: days(6) }, { Status__c: 'Diagnóstico', Entry_Date__c: days(6), Exit_Date__c: null }]));
    const { stages } = await c.getStageHistory(ACTOR, { caseId: CASE });
    expect(stages[0]).toMatchObject({ stage: 'Nuevo', days: 4 });
    expect(stages[1]).toMatchObject({ stage: 'Diagnóstico', leftAt: null, days: 6 });
  });

  it('getStageAssistant reads the Apex REST endpoint and summarizes what is missing', async () => {
    const { c, seen } = client(() => ({
      ok: true,
      data: {
        managed: true, status: 'Diagnostico', statusLabel: 'Diagnóstico', guidance: 'Revisa', keyFields: ['Subject'], slaDue: '2026-12-09T08:00:00Z', slaHours: 24, slaBreached: false, priorityLevel: 'P1',
        options: [{ status: 'Cotizar', label: 'Cotizar', missing: ['Falta el diagnóstico'], ready: false }, { status: 'Cerrar', label: 'Cerrar', missing: [], ready: true }],
      },
    }));
    const r = await c.getStageAssistant(ACTOR, { caseId: CASE });
    expect(seen[0]).toBe(`/services/apexrest/praxon/v1/case/${CASE}/stage`);
    expect(r).toMatchObject({ stage: 'Diagnóstico', canAdvance: true, missing: ['Falta el diagnóstico'], sla: { dueAt: '2026-12-09', hours: 24, breached: false } });
    expect(r.suggestions[0]).toContain('«Cerrar»');
  });

  it('getStageAssistant tells when the case does not use the new process', async () => {
    const { c } = client(() => ({ ok: true, data: { managed: false, status: 'New', options: [] } }));
    const r = await c.getStageAssistant(ACTOR, { caseId: CASE });
    expect(r).toMatchObject({ managed: false, canAdvance: false });
  });

  it('getAssetHistory finds the asset by serial number (escaped) and lists its cases', async () => {
    const { c, seen } = client((q) => {
      if (q.startsWith('SELECT COUNT()')) return rows([], 2);
      if (q.includes('FROM Asset')) return rows([{ Id: ASSET, Name: 'Autoclave', SerialNumber: "S'1", InstallDate: '2024-03-01', Account: { Name: 'Clínica' } }]);
      return rows([{ Id: CASE, CaseNumber: '00001', Subject: 'Fuga', Status: 'Closed', CreatedDate: days(3), Solution__c: 'Junta' }]);
    });
    const r = await c.getAssetHistory(ACTOR, { serialNumber: "S'1", limit: 3 });
    expect(seen[0]).toContain("SerialNumber = 'S\\'1'");
    expect(r).toMatchObject({ asset: { installedAt: '2024-03-01', account: 'Clínica' }, total: 2, cases: [{ resolution: 'Junta' }] });
  });

  it('getAssetHistory answers 404 for an unknown asset', async () => {
    const { c } = client(() => rows([]));
    await expect(c.getAssetHistory(ACTOR, { assetId: ASSET, limit: 3 })).rejects.toMatchObject({ status: 404 });
  });

  it('searchCases escapes the wildcards of the text and filters by status', async () => {
    const { c, seen } = client((q) => (q.startsWith('SELECT COUNT()') ? rows([], 1) : rows([{ Id: CASE, CaseNumber: '1', Status: 'New', OwnerId: '005xx0000000009', CreatedDate: days(1), LastModifiedDate: days(0) }])));
    const r = await c.searchCases(ACTOR, { text: '100%_x', status: 'New', limit: 5 });
    expect(seen[0]).toContain("LIKE '%100\\%\\_x%'");
    expect(seen[0]).toContain("Status = 'New'");
    expect(seen[0]).not.toContain('Description');
    expect(r.cases[0].owner).toEqual({ userId: '005xx0000000009' });
  });

  it('listMyQueue uses the user and their queues, orders by the priority score and flags own cases', async () => {
    const { c, seen } = client((q) => (q.includes('FROM GroupMember') ? rows([{ GroupId: '00Gxx0000000001' }]) : q.startsWith('SELECT COUNT()') ? rows([], 2) : rows([{ Id: 'a', CaseNumber: '1', Status: 'New', OwnerId: ACTOR.user, CreatedDate: days(2), LastModifiedDate: days(1) }, { Id: 'b', CaseNumber: '2', Status: 'New', OwnerId: '00Gxx0000000001', Owner: { Name: 'SAT' }, CreatedDate: days(1), LastModifiedDate: days(1) }])));
    const r = await c.listMyQueue(ACTOR, { limit: 8 });
    expect(seen[0]).toContain("Group.Type = 'Queue'");
    const cases = seen.find((q) => q.includes('FROM Case') && !q.startsWith('SELECT COUNT()'));
    expect(cases).toContain(`OwnerId IN ('${ACTOR.user}', '00Gxx0000000001')`); // no semi-join inside the OR: Salesforce rejects it
    expect(cases).not.toContain('(SELECT');
    expect(cases).toContain('ORDER BY Priority_Score__c DESC NULLS LAST');
    expect(r.cases.map((x) => x.mine)).toEqual([true, false]);
  });

  it('dev mode: "my queue" uses the configured Salesforce user instead of the console admin', async () => {
    const seen = [];
    const oauth = { accessToken: async () => ({ token: 'AT', instanceUrl: 'https://raypa--dev4.sandbox.my.salesforce.com' }), invalidate: () => {} };
    const fetchImpl = async (url) => {
      seen.push(new URL(String(url)).searchParams.get('q'));
      return { ok: true, status: 200, json: async () => ({ totalSize: 0, records: [] }) };
    };
    const c = new HttpSalesforce({ oauth, fetchImpl, userId: '005xx0000000009AAA' });
    await c.listMyQueue({ org: 'admin', user: 'admin:ana@raypa.es' }, { limit: 5 });
    expect(seen.join('\n')).toContain("OwnerId IN ('005xx0000000009AAA'");
  });

  it('dev mode logs the real Salesforce error to the terminal, and the caller still gets the short message', async () => {
    const oauth = { accessToken: async () => ({ token: 'SECRET-TOKEN', instanceUrl: 'https://raypa--dev4.sandbox.my.salesforce.com' }), invalidate: () => {} };
    const fetchImpl = async () => ({ ok: false, status: 400, text: async () => '[{"message":"No such column Foo__c","errorCode":"INVALID_FIELD"}]', body: { cancel: async () => {} } });
    const logged = [];
    const orig = console.error;
    console.error = (...a) => logged.push(a.join(' '));
    try {
      const c = new HttpSalesforce({ oauth, fetchImpl, debug: true });
      await expect(c.query(ACTOR, 'SELECT Foo__c FROM Case')).rejects.toMatchObject({ status: 400, message: expect.not.stringContaining('Foo__c') });
    } finally {
      console.error = orig;
    }
    expect(logged.join('\n')).toContain('INVALID_FIELD');
    expect(logged.join('\n')).not.toContain('SECRET-TOKEN');
  });

  it('findContactsAndAssets runs both searches', async () => {
    const { c } = client((q) => (q.includes('FROM Contact') ? rows([{ Id: '003', Name: 'Marta', Email: 'm@x.es', Account: { Name: 'Clínica' } }]) : rows([{ Id: ASSET, Name: 'Autoclave', SerialNumber: 'S1' }])));
    const r = await c.findContactsAndAssets(ACTOR, { text: 'mar', limit: 3 });
    expect(r.contacts[0]).toMatchObject({ name: 'Marta', phone: null, account: 'Clínica' });
    expect(r.assets[0]).toMatchObject({ serialNumber: 'S1', account: null });
  });
});
