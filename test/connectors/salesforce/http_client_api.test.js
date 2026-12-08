import { describe, it, expect } from 'vitest';
import { HttpSalesforce } from '../../../src/connectors/salesforce/http_client.js';
import { SalesforceError } from '../../../src/connectors/salesforce/errors.js';

const ACTOR = { org: '00Dxx0000000001', user: '005xx0000000001' };
const CASE = '500xx0000000001AAA';
const OPP = '006xx0000000001AAA';
const QUOTE = '0Q0xx0000000001AAA';
const LINE = '0QLxx0000000001AAA';
const PROD = '01txx0000000001AAA';
const BASE = 'https://raypa.my.salesforce.com/services/apexrest/praxon/v1';

/** Client whose fetch plays `replies` in order (a reply is an object { status, body } or an Error) and records requests. */
function client(replies) {
  const calls = [];
  const invalidated = [];
  const oauth = { accessToken: async () => ({ token: `AT${invalidated.length}`, instanceUrl: 'https://raypa.my.salesforce.com' }), invalidate: () => invalidated.push(1) };
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.authorization });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    const status = r.status ?? 200;
    return { ok: status < 400, status, json: async () => r.body, text: async () => JSON.stringify(r.body ?? ''), body: { cancel: async () => {} } };
  };
  return { c: new HttpSalesforce({ oauth, fetchImpl }), calls, invalidated };
}
const ok = (data = {}) => ({ body: { ok: true, data } });

describe('PraxonApi envelope', () => {
  it('ok:true returns the data', async () => {
    const { c, calls } = client([ok({ id: CASE, number: '1' })]);
    expect(await c.getCaseOverview(ACTOR, { caseId: CASE })).toEqual({ id: CASE, number: '1' });
    expect(calls[0]).toMatchObject({ url: `${BASE}/case/${CASE}/overview`, method: 'GET', auth: 'Bearer AT0' });
  });

  it('every ok:false code becomes a SalesforceError with its code, missing and the right status', async () => {
    for (const [code, status] of [['requirements', 422], ['rule', 422], ['conflict', 409], ['not_allowed', 422], ['invalid', 422]]) {
      const { c } = client([{ body: { ok: false, code, message: 'Texto de RAYPA', missing: code === 'requirements' ? ['Falta A', 'Falta B'] : undefined } }]);
      const err = await c.takeCase(ACTOR, { caseId: CASE }).catch((e) => e);
      expect(err).toBeInstanceOf(SalesforceError);
      expect(err).toMatchObject({ status, code, message: 'Texto de RAYPA', missing: code === 'requirements' ? ['Falta A', 'Falta B'] : [] });
    }
  });

  it('an ok:false without a message gets a short Spanish one; control characters are removed', async () => {
    const { c } = client([{ body: { ok: false, code: 'rule', message: 'Mal\u0000o‮' } }, { body: { ok: false, code: 'rule' } }]);
    expect((await c.takeCase(ACTOR, { caseId: CASE }).catch((e) => e)).message).toBe('Mal o');
    expect((await c.takeCase(ACTOR, { caseId: CASE }).catch((e) => e)).message).toMatch(/rechazado/);
  });

  it('a body that is not an envelope is a 502', async () => {
    const { c } = client([{ body: { foo: 1 } }]);
    await expect(c.getCaseWork(ACTOR, { caseId: CASE })).rejects.toMatchObject({ status: 502 });
  });

  it('HTTP errors map to short Spanish messages and never pass the body on', async () => {
    for (const [status, body, re, st] of [[400, { ok: false, code: 'invalid_id' }, /identificador/, 400], [404, { ok: false, code: 'not_found', message: 'SECRET' }, /No existe/, 404], [500, { ok: false, code: 'server_error', message: 'System.NullPointerException' }, /no ha confirmado/, 503]]) {
      const { c } = client([{ status, body }]);
      const err = await c.takeCase(ACTOR, { caseId: CASE }).catch((e) => e);
      expect(err).toMatchObject({ status: st });
      expect(err.message).toMatch(re);
      expect(err.message).not.toMatch(/SECRET|Exception/);
    }
    const { c } = client([{ status: 500, body: {} }]);
    expect((await c.getCaseWork(ACTOR, { caseId: CASE }).catch((e) => e)).message).toMatch(/no responde/);
  });

  it('POST is never repeated after a 5xx or a network error', async () => {
    const a = client([{ status: 500, body: {} }, ok()]);
    await expect(a.c.takeCase(ACTOR, { caseId: CASE })).rejects.toMatchObject({ status: 503 });
    expect(a.calls).toHaveLength(1);
    const b = client([new Error('ECONNRESET'), ok()]);
    await expect(b.c.addCaseNote(ACTOR, { caseId: CASE, body: 'x' })).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/no ha confirmado/) });
    expect(b.calls).toHaveLength(1);
  });

  it('a rejected token is refreshed once and the POST is repeated with the new token', async () => {
    const { c, calls, invalidated } = client([{ status: 401, body: {} }, ok({ owner: { id: 'x' } })]);
    expect(await c.takeCase(ACTOR, { caseId: CASE })).toEqual({ owner: { id: 'x' } });
    expect(calls.map((x) => x.auth)).toEqual(['Bearer AT0', 'Bearer AT1']);
    expect(invalidated).toHaveLength(1);
    expect(calls[1].body).toEqual({});
    const twice = client([{ status: 401, body: {} }]);
    await expect(twice.c.takeCase(ACTOR, { caseId: CASE })).rejects.toMatchObject({ status: 401 });
    expect(twice.calls).toHaveLength(2);
  });
});

describe('PraxonApi requests', () => {
  it('builds each URL and body with only the documented fields', async () => {
    const { c, calls } = client([ok()]);
    const A = ACTOR;
    await c.getRelatedCases(A, { caseId: CASE });
    await c.getCaseNotes(A, { caseId: CASE, limit: 500 });
    await c.getCaseFiles(A, { caseId: CASE });
    await c.assignCase(A, { caseId: CASE, ownerId: '00Gxx0000000001AAA' });
    await c.changeCaseStatus(A, { caseId: CASE, status: 'Diagnóstico', expectedStatus: 'Nuevo', extra: 'x' });
    await c.classifyCase(A, { caseId: CASE, recordType: 'SAT', fields: { Priority: 'Alta' } });
    await c.updateCaseFields(A, { caseId: CASE, fields: { Carrier__c: 'SEUR', Checklist_Completed__c: true }, expectedStatus: 'Nuevo' });
    await c.addCaseNote(A, { caseId: CASE, body: ' hola ' });
    await c.sendCaseEmail(A, { caseId: CASE, to: ['a@x.es'], cc: [], subject: 'S', body: 'B', attachmentIds: ['069xx0000000001AAA'], foo: 1 });
    await c.createRelatedCase(A, { caseId: CASE, mode: 'derived', subject: 'S', description: '', reason: 'R' });
    await c.logCaseTime(A, { caseId: CASE, minutes: 30, subject: 'Llamada' });
    await c.createWorkOrder(A, { caseId: CASE, subject: 'S', workSubtype: 'Taller' });
    await c.createServiceAppointment(A, { caseId: CASE, subject: 'S', earliestStart: '2026-12-10T08:00:00Z', dueDate: '2026-12-12T08:00:00Z', durationMinutes: 60 });
    await c.linkAsset(A, { caseId: CASE, assetId: '02ixx0000000001AAA' });
    const rest = calls.map((x) => `${x.method} ${x.url.slice(BASE.length)}`);
    expect(rest).toEqual([
      `GET /case/${CASE}/related`,
      `GET /case/${CASE}/notes?limit=50`,
      `GET /case/${CASE}/files`,
      `POST /case/${CASE}/assign`,
      `POST /case/${CASE}/status`,
      `POST /case/${CASE}/classify`,
      `POST /case/${CASE}/fields`,
      `POST /case/${CASE}/note`,
      `POST /case/${CASE}/email`,
      `POST /case/${CASE}/related`,
      `POST /case/${CASE}/time`,
      `POST /case/${CASE}/work-order`,
      `POST /case/${CASE}/appointment`,
      `POST /case/${CASE}/asset`,
    ]);
    expect(calls[3].body).toEqual({ ownerId: '00Gxx0000000001AAA' });
    expect(calls[4].body).toEqual({ status: 'Diagnóstico', expected: { status: 'Nuevo' } });
    expect(calls[5].body).toEqual({ recordType: 'SAT', fields: { Priority: 'Alta' } });
    expect(calls[6].body).toEqual({ fields: { Carrier__c: 'SEUR', Checklist_Completed__c: true }, expected: { status: 'Nuevo' } });
    expect(calls[7].body).toEqual({ body: 'hola' });
    expect(calls[8].body).toEqual({ to: ['a@x.es'], subject: 'S', body: 'B', attachmentIds: ['069xx0000000001AAA'] });
    expect(calls[9].body).toEqual({ mode: 'derived', subject: 'S', reason: 'R' });
    expect(calls[11].body).toEqual({ subject: 'S', workSubtype: 'Taller' });
    expect(calls[12].body).toMatchObject({ durationMinutes: 60 });
  });

  it('commercial URLs encode their query parameters', async () => {
    const { c, calls } = client([ok()]);
    const A = ACTOR;
    await c.getCaseQuotes(A, { caseId: CASE });
    await c.getAccountOpportunities(A, { accountId: '001xx0000000001AAA' });
    await c.getAccountOpportunities(A, { accountId: '001xx0000000001AAA', open: false });
    await c.getQuoteLines(A, { quoteId: QUOTE });
    await c.searchQuoteProducts(A, { quoteId: QUOTE, q: 'junta & más' });
    await c.getQuoteAccessories(A, { quoteId: QUOTE, productId: PROD });
    await c.getFavoriteQuotes(A, { opportunityId: OPP, group: 'A B', lang: 'es' });
    await c.getQuotePdfLink(A, { quoteId: QUOTE, mode: 'proforma' });
    expect(calls.map((x) => x.url.slice(BASE.length))).toEqual([
      `/case/${CASE}/quotes`,
      '/account/001xx0000000001AAA/opportunities?open=true',
      '/account/001xx0000000001AAA/opportunities?open=false',
      `/quote/${QUOTE}/lines`,
      `/products/search?q=junta+%26+m%C3%A1s&quoteId=${QUOTE}`,
      `/quote/${QUOTE}/accessories?productId=${PROD}`,
      `/opportunity/${OPP}/favorites?group=A+B&lang=es`,
      `/quote/${QUOTE}/pdf-link?mode=proforma`,
    ]);
  });

  it('commercial writes send the documented bodies', async () => {
    const { c, calls } = client([ok()]);
    const A = ACTOR;
    await c.createCaseOpportunity(A, { caseId: CASE, brand: 'TERRA', name: 'Op' });
    await c.createCaseQuote(A, { caseId: CASE, opportunityId: OPP, name: 'Q' });
    await c.addQuoteLine(A, { quoteId: QUOTE, productId: PROD, quantity: 2, discount: 5 });
    await c.updateQuoteLine(A, { quoteId: QUOTE, lineId: LINE, quantity: 3 });
    await c.removeQuoteLines(A, { quoteId: QUOTE, lineIds: [LINE] });
    await c.addQuoteAccessories(A, { quoteId: QUOTE, parentLineId: LINE, productIds: [PROD] });
    await c.createQuoteFromFavorite(A, { opportunityId: OPP, favoriteQuoteId: QUOTE, name: 'N', caseId: CASE });
    expect(calls.map((x) => [x.url.slice(BASE.length), x.body])).toEqual([
      [`/case/${CASE}/opportunity`, { brand: 'TERRA', name: 'Op' }],
      [`/case/${CASE}/quote`, { opportunityId: OPP, name: 'Q' }],
      [`/quote/${QUOTE}/line`, { productId: PROD, quantity: 2, discount: 5 }],
      [`/quote/${QUOTE}/line/${LINE}`, { quantity: 3 }],
      [`/quote/${QUOTE}/lines/delete`, { lineIds: [LINE] }],
      [`/quote/${QUOTE}/accessories`, { parentLineId: LINE, productIds: [PROD] }],
      [`/opportunity/${OPP}/from-favorite`, { favoriteQuoteId: QUOTE, name: 'N', caseId: CASE }],
    ]);
  });

  it('invalid ids and parameters are refused before any request', async () => {
    const { c, calls } = client([ok()]);
    const A = ACTOR;
    const bad = [
      () => c.getCaseOverview(A, { caseId: '../x' }),
      () => c.takeCase(A, { caseId: "500' OR" }),
      () => c.getQuoteLines(A, { quoteId: 'nope' }),
      () => c.updateQuoteLine(A, { quoteId: QUOTE, lineId: 'a/b', quantity: 1 }),
      () => c.assignCase(A, { caseId: CASE, ownerId: '001xx0000000001AAA' }),
      () => c.sendCaseEmail(A, { caseId: CASE, to: ['no-email'], subject: 's', body: 'b' }),
      () => c.sendCaseEmail(A, { caseId: CASE, to: ['a@x.es', 'b@x.es', 'c@x.es'], cc: ['d@x.es', 'e@x.es', 'f@x.es'], subject: 's', body: 'b' }),
      () => c.logCaseTime(A, { caseId: CASE, minutes: 1000, subject: 's' }),
      () => c.createWorkOrder(A, { caseId: CASE, subject: 's', workSubtype: 'Otro' }),
      () => c.createRelatedCase(A, { caseId: CASE, mode: 'x', subject: 's' }),
      () => c.addCaseNote(A, { caseId: CASE, body: '   ' }),
      () => c.updateCaseFields(A, { caseId: CASE, fields: { 'a-b': 1 } }),
      () => c.updateCaseFields(A, { caseId: CASE, fields: {} }),
      () => c.addQuoteLine(A, { quoteId: QUOTE, productId: PROD, discount: 101 }),
      () => c.updateQuoteLine(A, { quoteId: QUOTE, lineId: LINE }),
      () => c.removeQuoteLines(A, { quoteId: QUOTE, lineIds: [] }),
      () => c.createCaseOpportunity(A, { caseId: CASE, brand: 'X' }),
      () => c.getQuotePdfLink(A, { quoteId: QUOTE, mode: 'x' }),
      () => c.createServiceAppointment(A, { caseId: CASE, subject: 's', earliestStart: 'mañana', dueDate: '2026-12-12', durationMinutes: 30 }),
    ];
    for (const f of bad) await expect(f()).rejects.toBeInstanceOf(SalesforceError);
    expect(calls).toHaveLength(0);
  });
});
