import { describe, it, expect } from 'vitest';
import { FakeSalesforce, SAMPLE } from '../../../src/connectors/salesforce/fake.js';

const NOW = Date.parse('2026-12-07T10:00:00Z');
const ME = { org: '00Dxx0000000001', user: SAMPLE.user1 };
const [C1, C2, C3, C4] = SAMPLE.cases;
const fake = () => new FakeSalesforce({ now: () => NOW });
const fails = async (p, props) => {
  const e = await p.then(() => null, (x) => x);
  expect(e, 'expected a SalesforceError').not.toBeNull();
  expect(e).toMatchObject(props);
  return e;
};

describe('FakeSalesforce case operations', () => {
  it('refuses a missing actor and unknown cases', async () => {
    await fails(fake().takeCase(null, { caseId: C1 }), { status: 403 });
    await fails(fake().getCaseOverview(ME, { caseId: '500xx0000000099AAA' }), { status: 404 });
  });

  it('overview, work, related, notes and files read the case state', async () => {
    const f = fake();
    const o = await f.getCaseOverview(ME, { caseId: C1 });
    expect(o).toMatchObject({ number: '00012301', status: 'Diagnóstico', pendingResponse: true, owner: { type: 'user' }, counts: { emails: 3, workOrders: 1, notes: 1 }, account: { name: 'Hospital Sant Joan' } });
    expect(o.stage.options[0]).toMatchObject({ status: 'Propuesta', ready: false });
    expect((await f.getCaseOverview(ME, { caseId: C2 })).owner).toMatchObject({ type: 'queue', name: SAMPLE.queue });
    expect((await f.getCaseWork(ME, { caseId: C1 })).workOrders).toHaveLength(1);
    expect(await f.getRelatedCases(ME, { caseId: C1 })).toEqual({ parent: null, children: [], quality: null });
    expect((await f.getCaseNotes(ME, { caseId: C1, limit: 1 })).notes).toHaveLength(1);
    expect((await f.getCaseFiles(ME, { caseId: C1 })).files[0]).toMatchObject({ extension: 'jpg', fromEmail: true });
  });

  it('take and assign change the owner; assign only to known users or the queue', async () => {
    const f = fake();
    expect((await f.takeCase(ME, { caseId: C2 })).owner.id).toBe(ME.user);
    expect((await f.getCaseOverview(ME, { caseId: C2 })).owner).toMatchObject({ id: ME.user, name: 'Ana Roca' });
  });

  it('assign guards: wrong type, unknown user, queue ok', async () => {
    const f = fake();
    await fails(f.assignCase(ME, { caseId: C2, ownerId: SAMPLE.assets[0] }), { code: 'not_allowed' });
    await fails(f.assignCase(ME, { caseId: C2, ownerId: '005xx0000000777AAA' }), { code: 'invalid' });
    const q = await f.assignCase(ME, { caseId: C1, ownerId: '00G000000000001AAA' });
    expect(q.owner).toMatchObject({ type: 'queue', name: SAMPLE.queue });
    await fails(f.takeCase(ME, { caseId: C4 }), { code: 'rule' });
  });

  it('changeCaseStatus: conflict, requirements, not_allowed and success with history', async () => {
    const f = fake();
    await fails(f.changeCaseStatus(ME, { caseId: C3, status: 'Resolución', expectedStatus: 'Nuevo' }), { status: 409, code: 'conflict' });
    await fails(f.changeCaseStatus(ME, { caseId: C3, status: 'Cerrado', expectedStatus: 'Propuesta' }), { code: 'not_allowed', status: 422 });
    const req = await fails(f.changeCaseStatus(ME, { caseId: C3, status: 'Resolución', expectedStatus: 'Propuesta' }), { code: 'requirements' });
    expect(req.missing).toEqual(['Falta: Propuesta al cliente']);
    expect(await f.changeCaseStatus(ME, { caseId: C1, status: 'Propuesta', expectedStatus: 'Diagnóstico' }).catch((e) => e.missing)).toEqual(['Falta: Diagnóstico técnico']);
    await f.updateCaseFields(ME, { caseId: C1, fields: { Preliminary_Diagnosis__c: 'x' } });
    const f2 = fake();
    // C2 (Nuevo) has a contact: it can move on
    const r = await f2.changeCaseStatus(ME, { caseId: C2, status: 'Diagnóstico' });
    expect(r).toEqual({ status: 'Diagnóstico', statusLabel: 'Diagnóstico', warnings: [] });
    expect((await f2.getStageHistory(ME, { caseId: C2 })).stages.map((s) => s.stage)).toEqual(['Nuevo', 'Diagnóstico']);
    expect((await fake().getStageHistory(ME, { caseId: C2 })).stages).toHaveLength(1); // state is per instance
  });

  it('classifyCase only classifies once, with allowed types and fields', async () => {
    const f = fake();
    await fails(f.classifyCase(ME, { caseId: C1, recordType: 'SAT' }), { code: 'not_allowed' }); // already SAT
    const f2 = fake();
    await fails(f2.classifyCase(ME, { caseId: C2, recordType: 'Closed' }), { code: 'not_allowed' });
    await fails(f2.classifyCase(ME, { caseId: C2, recordType: 'SAT', fields: { OwnerId: 'x' } }), { code: 'not_allowed' });
    expect(await f2.classifyCase(ME, { caseId: C2, recordType: 'Ventas_Services', fields: { Priority: 'Alta' } })).toEqual({ recordType: 'Ventas_Services' });
    expect((await f2.getCaseOverview(ME, { caseId: C2 })).recordType).toBe('Ventas_Services');
  });

  it('updateCaseFields: closed list, types, SATNotes appended, expected conflict', async () => {
    const f = fake();
    await fails(f.updateCaseFields(ME, { caseId: C1, fields: { Priority: 'Alta' } }), { code: 'not_allowed' });
    await fails(f.updateCaseFields(ME, { caseId: C1, fields: { Process_v2__c: false } }), { code: 'not_allowed' });
    await fails(f.updateCaseFields(ME, { caseId: C1, fields: { Estimated_Delivery_Date__c: 'mañana' } }), { code: 'invalid' });
    await fails(f.updateCaseFields(ME, { caseId: C1, fields: { CAE_Managed__c: 'si' } }), { code: 'invalid' });
    await fails(f.updateCaseFields(ME, { caseId: C1, fields: { Carrier__c: 'X' }, expectedStatus: 'Nuevo' }), { code: 'conflict', status: 409 });
    await f.updateCaseFields(ME, { caseId: C1, fields: { SATNotes__c: 'uno' } });
    const r = await f.updateCaseFields(ME, { caseId: C1, fields: { SATNotes__c: 'dos' }, expectedStatus: 'Diagnóstico' });
    expect(r.changed.SATNotes__c).toEqual({ from: 'uno', to: 'uno\ndos' });
  });

  it('notes: validated and listed newest first', async () => {
    const f = fake();
    await fails(f.addCaseNote(ME, { caseId: C1, body: ' ' }), { code: 'invalid' });
    await fails(f.addCaseNote(ME, { caseId: C1, body: 'x'.repeat(4001) }), { code: 'invalid' });
    const { id } = await f.addCaseNote(ME, { caseId: C1, body: 'Llamado al cliente' });
    const { notes } = await f.getCaseNotes(ME, { caseId: C1 });
    expect(notes[0]).toMatchObject({ id, body: 'Llamado al cliente' });
    expect(notes).toHaveLength(2);
  });

  it('sendCaseEmail only to known addresses, attachments only from the case', async () => {
    const f = fake();
    await fails(f.sendCaseEmail(ME, { caseId: C1, to: ['externo@ejemplo.com'], subject: 's', body: 'b' }), { code: 'not_allowed' });
    await fails(f.sendCaseEmail(ME, { caseId: C1, to: ['marta.puig@santjoan.example'], subject: 's', body: 'b', attachmentIds: ['069xx0000000099AAA'] }), { code: 'not_allowed' });
    await fails(f.sendCaseEmail(ME, { caseId: C1, to: [], subject: 's', body: 'b' }), { code: 'invalid' });
    await fails(f.sendCaseEmail(ME, { caseId: C1, to: ['marta.puig@santjoan.example'], subject: '', body: 'b' }), { code: 'invalid' });
    const r = await f.sendCaseEmail(ME, { caseId: C1, to: ['Marta.Puig@santjoan.example'], cc: [], subject: 'Re', body: 'Hola', attachmentIds: ['069000000000001AAA'] });
    expect(r.emailMessageId).toBeTruthy();
    const emails = await f.getCaseEmails(ME, { caseId: C1, limit: 1 });
    expect(emails.emails[0]).toMatchObject({ direction: 'outgoing', subject: 'Re', from: 'sat@raypa.com' });
    expect((await f.getCaseOverview(ME, { caseId: C1 })).pendingResponse).toBe(false);
  });

  it('related cases: derived needs a reason; the child links to the parent', async () => {
    const f = fake();
    await fails(f.createRelatedCase(ME, { caseId: C1, mode: 'x', subject: 's' }), { code: 'invalid' });
    await fails(f.createRelatedCase(ME, { caseId: C1, mode: 'derived', subject: 's' }), { code: 'requirements' });
    const { caseId, number } = await f.createRelatedCase(ME, { caseId: C1, mode: 'derived', subject: 'Derivado', reason: 'Calidad' });
    expect(number).toMatch(/^\d{8}$/);
    const rel = await f.getRelatedCases(ME, { caseId: C1 });
    expect(rel.children[0]).toMatchObject({ id: caseId, derivationReason: 'Calidad' });
    expect((await f.getRelatedCases(ME, { caseId })).parent).toMatchObject({ id: C1 });
    expect((await f.getCaseContext(ME, { caseId })).account).toBe('Hospital Sant Joan');
  });

  it('time, work orders, appointments and asset', async () => {
    const f = fake();
    await fails(f.logCaseTime(ME, { caseId: C1, minutes: 0, subject: 's' }), { code: 'invalid' });
    expect((await f.logCaseTime(ME, { caseId: C1, minutes: 45, subject: 'Llamada' })).id).toBeTruthy();
    await fails(f.createWorkOrder(ME, { caseId: C1, subject: 's', workSubtype: 'Otro' }), { code: 'not_allowed' });
    await fails(f.createWorkOrder(ME, { caseId: C4, subject: 's', workSubtype: 'Taller' }), { code: 'rule' });
    const wo = await f.createWorkOrder(ME, { caseId: C1, subject: 'Taller', description: 'd', workSubtype: 'Taller' });
    expect((await f.getCaseWork(ME, { caseId: C1 })).workOrders.map((w) => w.id)).toContain(wo.id);
    await fails(f.createServiceAppointment(ME, { caseId: C1, workOrderId: '0WO000000000999AAA', subject: 's', earliestStart: '2026-12-10', dueDate: '2026-12-11', durationMinutes: 60 }), { code: 'invalid' });
    await fails(f.createServiceAppointment(ME, { caseId: C1, workOrderId: wo.id, subject: 's', earliestStart: '2026-12-12', dueDate: '2026-12-11', durationMinutes: 60 }), { code: 'rule' });
    const sa = await f.createServiceAppointment(ME, { caseId: C1, workOrderId: wo.id, subject: 'Visita', earliestStart: '2026-12-10', dueDate: '2026-12-12', durationMinutes: 60 });
    expect(sa.number).toBeTruthy();
    expect((await f.getCaseWork(ME, { caseId: C1 })).appointments[0]).toMatchObject({ schedStart: null, parentId: wo.id });
    await fails(f.linkAsset(ME, { caseId: C1, assetId: SAMPLE.assets[1] }), { code: 'rule' });
    await fails(f.linkAsset(ME, { caseId: C1, assetId: '02i000000000099AAA' }), { code: 'invalid' });
    expect((await f.linkAsset(ME, { caseId: C1, assetId: SAMPLE.assets[0] })).asset.serialNumber).toBe('AC-2231');
  });
});

describe('FakeSalesforce commercial part', () => {
  it('opportunity then quote, only for the same account and an open opportunity', async () => {
    const f = fake();
    const before = await f.getCaseQuotes(ME, { caseId: C3 });
    expect(before.quotes).toHaveLength(1);
    const opp = await f.createCaseOpportunity(ME, { caseId: C1, brand: 'RAYPA' });
    const opps = await f.getAccountOpportunities(ME, { accountId: '001000000000001AAA' });
    expect(opps.opportunities.map((o) => o.id)).toContain(opp.id);
    expect(opps.opportunities.find((o) => o.id === opp.id)).toMatchObject({ stage: 'CONSULTA (0 - 10%)', isClosed: false });
    await fails(f.createCaseOpportunity(ME, { caseId: C1, brand: 'X' }), { code: 'not_allowed' });
    const closed = (await f.getAccountOpportunities(ME, { accountId: '001000000000002AAA', open: false })).opportunities[0];
    await fails(f.createCaseQuote(ME, { caseId: C2, opportunityId: closed.id }), { code: 'not_allowed' });
    await fails(f.createCaseQuote(ME, { caseId: C2, opportunityId: opp.id }), { code: 'not_allowed' }); // other account
    await fails(f.createCaseQuote(ME, { caseId: C1, opportunityId: '006000000000999AAA' }), { status: 404 });
    const q = await f.createCaseQuote(ME, { caseId: C1, opportunityId: opp.id, name: 'Oferta' });
    expect((await f.getCaseOverview(ME, { caseId: C1 })).hasQuote).toBe(true);
    expect((await f.getCaseQuotes(ME, { caseId: C1 })).quotes[0]).toMatchObject({ id: q.id, status: 'Abierta', isEditable: true, total: 0 });
  });

  it('lines: add, discount rules, update, remove, accessories and totals', async () => {
    const f = fake();
    const quoteId = (await f.getCaseQuotes(ME, { caseId: C3 })).quotes[0].id;
    const { products } = await f.searchQuoteProducts(ME, { quoteId, q: 'junta' });
    expect(products.map((p) => p.code)).toContain('JUN-250');
    await fails(f.searchQuoteProducts(ME, { quoteId, q: ' ' }), { status: 400 });
    const rev = (await f.searchQuoteProducts(ME, { quoteId, q: 'revisión' })).products[0];
    await fails(f.addQuoteLine(ME, { quoteId, productId: rev.productId, discount: 5 }), { code: 'rule' });
    await fails(f.addQuoteLine(ME, { quoteId, productId: products[0].productId, discount: 50 }), { code: 'rule' });
    await fails(f.addQuoteLine(ME, { quoteId, productId: '01t000000000999AAA' }), { code: 'not_allowed' });
    const { lineId } = await f.addQuoteLine(ME, { quoteId, productId: rev.productId, quantity: 2 });
    let lines = await f.getQuoteLines(ME, { quoteId });
    expect(lines.context.isEditable).toBe(true);
    expect(lines.lines.find((l) => l.id === lineId).total).toBe(640);
    await f.updateQuoteLine(ME, { quoteId, lineId, quantity: 1 });
    await fails(f.updateQuoteLine(ME, { quoteId, lineId, discount: 3 }), { code: 'rule' });
    expect((await f.getCaseQuotes(ME, { caseId: C3 })).quotes[0].total).toBe(405);
    const parent = lines.lines.find((l) => l.productCode === 'JUN-250');
    const acc = await f.getQuoteAccessories(ME, { quoteId, productId: parent.productId });
    expect(acc.accessories[0]).toMatchObject({ code: 'LUB-01', recommended: true });
    await fails(f.addQuoteAccessories(ME, { quoteId, parentLineId: parent.id, productIds: [rev.productId] }), { code: 'not_allowed' });
    const added = await f.addQuoteAccessories(ME, { quoteId, parentLineId: parent.id, productIds: [acc.accessories[0].productId] });
    expect(added.lineIds).toHaveLength(1);
    await fails(f.removeQuoteLines(ME, { quoteId, lineIds: ['0QL000000000999AAA'] }), { status: 404 });
    await f.removeQuoteLines(ME, { quoteId, lineIds: [parent.id] }); // its accessory goes with it
    lines = await f.getQuoteLines(ME, { quoteId });
    expect(lines.lines.map((l) => l.id)).toEqual([lineId]);
  });

  it('a line of another quote is not found, and favorites create an open quote', async () => {
    const f = fake();
    const q3 = (await f.getCaseQuotes(ME, { caseId: C3 })).quotes[0].id;
    const line = (await f.getQuoteLines(ME, { quoteId: q3 })).lines[0].id;
    const opp = await f.createCaseOpportunity(ME, { caseId: C1 });
    const q1 = await f.createCaseQuote(ME, { caseId: C1, opportunityId: opp.id });
    await fails(f.updateQuoteLine(ME, { quoteId: q1.id, lineId: line, quantity: 2 }), { status: 404 });
    const { favorites } = await f.getFavoriteQuotes(ME, { opportunityId: opp.id });
    await fails(f.createQuoteFromFavorite(ME, { opportunityId: opp.id, favoriteQuoteId: favorites[0].id, name: 'F', lineIds: ['0QL000000000999AAA'], caseId: C1 }), { code: 'not_allowed' });
    await fails(f.createQuoteFromFavorite(ME, { opportunityId: opp.id, favoriteQuoteId: '0Q0000000000999AAA', name: 'F', caseId: C1 }), { code: 'invalid' });
    await fails(f.createQuoteFromFavorite(ME, { opportunityId: opp.id, favoriteQuoteId: favorites[0].id, name: 'F', caseId: C2 }), { code: 'not_allowed' });
    const fq = await f.createQuoteFromFavorite(ME, { opportunityId: opp.id, favoriteQuoteId: favorites[0].id, name: 'Desde favorito', caseId: C1 });
    expect((await f.getQuoteLines(ME, { quoteId: fq.id })).lines).toHaveLength(2);
    expect((await f.getQuotePdfLink(ME, { quoteId: fq.id, mode: 'quoteacc' })).url).toBe(`/apex/quoteBuilderPDFPreviewer?Id=${fq.id}&mode=quoteacc`);
    await fails(f.getQuotePdfLink(ME, { quoteId: fq.id, mode: 'zip' }), { code: 'invalid' });
  });
});
