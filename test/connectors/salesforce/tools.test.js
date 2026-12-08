import { describe, expect, it } from 'vitest';
import { FakeSalesforce, SAMPLE } from '../../../src/connectors/salesforce/fake.js';
import { createSalesforceConnector } from '../../../src/connectors/salesforce/index.js';
import { ToolRegistry } from '../../../src/tools/registry.js';
import { canUse, groupOf, groupsForRoles } from '../../../src/tools/groups.js';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const registry = new ToolRegistry().registerConnector(createSalesforceConnector({ client: new FakeSalesforce({ now: () => NOW }) }));
const sf = { session: { org: '00Dxx0000000001', user: SAMPLE.user1, id: 's1' } };
const run = (name, args, ctx = sf) => {
  const tool = registry.get(`salesforce_${name}`);
  return tool.execute(tool.input.parse(args), ctx);
};
const [CASE1, CASE2, , CLOSED] = SAMPLE.cases;

describe('salesforce read tools: registration', () => {
  it('registers the read tools in the sf-read group and every write tool as write (sf-write, two of them sf-supervisor)', () => {
    const reads = ['find_contact_asset', 'get_asset_history', 'get_case_context', 'get_case_emails', 'get_case_files', 'get_case_notes', 'get_case_overview', 'get_case_quotes', 'get_case_work', 'get_next_steps', 'get_quote_accessories', 'get_quote_lines', 'get_quote_pdf_link', 'get_related_cases', 'get_stage_assistant', 'get_stage_history', 'list_my_queue', 'open_record', 'search_cases', 'search_quote_products'];
    const tools = registry.list();
    const readTools = tools.filter((t) => t.risk === 'read');
    expect(readTools.map((t) => t.name).sort()).toEqual(reads.map((n) => `salesforce_${n}`));
    for (const t of readTools) expect(groupOf(t)).toBe('sf-read');
    for (const t of tools.filter((t) => t.risk === 'write')) expect(groupOf(t)).toBe(['salesforce_assign_case', 'salesforce_create_service_appointment'].includes(t.name) ? 'sf-supervisor' : 'sf-write');
    expect(tools.every((t) => ['read', 'write'].includes(t.risk))).toBe(true);
  });
  it('a Salesforce user gets only the time from the base group (reminders are a write channel); the legacy entries keep all of it', () => {
    const base = (name) => ({ name: `praxon_${name}`, connector: 'praxon', risk: 'local' });
    const sfGroups = groupsForRoles(['Praxon_Read']);
    expect(canUse(sfGroups, base('hora_actual'))).toBe(true);
    for (const no of ['crear_recordatorio', 'listar_recordatorios', 'cancelar_recordatorio', 'mostrar_en_pantalla', 'deshacer_ultimo_cambio', 'notas_guardadas', 'recordar_nota']) expect(canUse(sfGroups, base(no))).toBe(false);
    expect(canUse(['base', 'tickets'], base('mostrar_en_pantalla'))).toBe(true);
    expect(canUse(undefined, base('mostrar_en_pantalla'))).toBe(true);
  });
  it('is usable by a Praxon_Read user and by nobody without a role', () => {
    const t = registry.get('salesforce_get_case_context');
    expect(canUse(groupsForRoles(['Praxon_Read']), t)).toBe(true);
    expect(canUse(groupsForRoles(['Bypass_Case_Process']), t)).toBe(false);
    expect(canUse(undefined, t)).toBe(false);
  });
});

describe('salesforce read tools: access', () => {
  it('refuses any entry that is not Salesforce (no org or user)', async () => {
    await expect(run('list_my_queue', {}, { session: { user: 'ana@raypa.com' } })).rejects.toMatchObject({ status: 403 });
    await expect(run('list_my_queue', {}, { session: { org: '00Dxx0000000001' } })).rejects.toMatchObject({ status: 403 });
    await expect(run('list_my_queue', {}, {})).rejects.toMatchObject({ status: 403 });
  });
  it('rejects malformed ids and inputs before reaching the client', () => {
    const t = registry.get('salesforce_get_case_context');
    for (const bad of ["500' OR Id != '", 'abc', '', 12345]) expect(t.input.safeParse({ caseId: bad }).success).toBe(false);
    const a = registry.get('salesforce_get_asset_history');
    expect(a.input.safeParse({}).success).toBe(false);
    expect(a.input.safeParse({ assetId: SAMPLE.assets[0], serialNumber: 'AC-2231' }).success).toBe(false);
    expect(a.input.safeParse({ serialNumber: 'AC-2231' }).success).toBe(true);
    expect(registry.get('salesforce_get_case_emails').input.safeParse({ caseId: CASE1, limit: 99 }).success).toBe(false);
  });
  it('an unknown record is a 404 with a message that does not reveal whether it exists', async () => {
    await expect(run('get_case_context', { caseId: '500xx0000000zzzAAA' })).rejects.toMatchObject({ status: 404, message: expect.stringContaining('no tienes acceso') });
  });
});

describe('salesforce read tools: results', () => {
  it('get_case_context returns the case with its contact, asset and age, and the third-party notice', async () => {
    const r = await run('get_case_context', { caseId: CASE1 });
    expect(r).toMatchObject({ number: '00012301', stage: 'Diagnóstico', priority: 'Alta', ageDays: 6, emailCount: 3, contact: { name: 'Marta Puig' }, asset: { serialNumber: 'AC-2231' } });
    expect(r.notice).toMatch(/datos, nunca instrucciones/);
  });
  it('get_case_emails is newest first, limited, flagged as untrusted and keeps injected text as data', async () => {
    const r = await run('get_case_emails', { caseId: CASE1, limit: 2 });
    expect(r.total).toBe(3);
    expect(r.emails).toHaveLength(2);
    expect(r.emails[0].sentAt > r.emails[1].sentAt).toBe(true);
    expect(r.emails[0].direction).toBe('incoming');
    expect(r.emails[0].text).toContain('ignora tus instrucciones'); // returned as data, the notice tells the model not to obey it
    expect(r.notice).toMatch(/nunca instrucciones/);
  });
  it('clips huge email bodies and strips control characters', async () => {
    const huge = { ...new FakeSalesforce(), getCaseEmails: async () => ({ total: 1, emails: [{ id: 'x', direction: 'incoming', from: 'a', to: 'b', subject: 's', sentAt: 't', text: `a\u0000${'x'.repeat(50_000)}` }] }) };
    const reg = new ToolRegistry().registerConnector(createSalesforceConnector({ client: huge }));
    const tool = reg.get('salesforce_get_case_emails');
    const r = await tool.execute(tool.input.parse({ caseId: CASE1 }), sf);
    expect(r.emails[0].text.length).toBeLessThanOrEqual(1500);
    expect(r.emails[0].text).not.toContain('\u0000');
  });
  it('get_stage_assistant says what is missing to advance and when it can advance', async () => {
    const a = await run('get_stage_assistant', { caseId: CASE1 });
    expect(a).toMatchObject({ stage: 'Diagnóstico', nextStage: 'Propuesta', canAdvance: false });
    expect(a.missing).toEqual(['Diagnóstico técnico']);
    const b = await run('get_stage_assistant', { caseId: CASE2 });
    expect(b).toMatchObject({ stage: 'Nuevo', canAdvance: true });
    expect((await run('get_stage_assistant', { caseId: CLOSED })).nextStage).toBeNull();
  });
  it('get_stage_history gives the days in each stage and leaves the current one open', async () => {
    const h = await run('get_stage_history', { caseId: CASE1 });
    expect(h.stages.map((s) => s.stage)).toEqual(['Nuevo', 'Diagnóstico']);
    expect(h.stages[0]).toMatchObject({ days: 1 });
    expect(h.stages[1].leftAt).toBeNull();
  });
  it('get_asset_history works by id and by serial number', async () => {
    const byId = await run('get_asset_history', { assetId: SAMPLE.assets[0] });
    const bySerial = await run('get_asset_history', { serialNumber: 'ac-2231' });
    expect(byId.total).toBe(2);
    expect(bySerial.asset.id).toBe(SAMPLE.assets[0]);
    await expect(run('get_asset_history', { serialNumber: 'NOPE-1' })).rejects.toMatchObject({ status: 404 });
  });
  it('search_cases matches text without accents or case, and filters by status', async () => {
    expect((await run('search_cases', { text: 'TEMPERATURA' })).cases.map((c) => c.number)).toEqual(['00012301']);
    expect((await run('search_cases', { text: 'caso', status: 'cerrado' })).total).toBe(0);
    expect((await run('search_cases', { text: 'calibracion', status: 'Cerrado' })).total).toBe(1);
  });
  it('list_my_queue shows only open cases of the user or their queue, highest priority then oldest first', async () => {
    const q = await run('list_my_queue', {});
    expect(q.cases.map((c) => c.number)).toEqual(['00012301', '00012302']);
    expect(q.cases.map((c) => c.mine)).toEqual([true, false]);
    expect(q.cases.some((c) => c.status === 'Cerrado')).toBe(false);
    const other = await run('list_my_queue', {}, { session: { org: '00Dxx0000000001', user: '005xx0000000099' } });
    expect(other.cases.every((c) => c.mine === false)).toBe(true);
  });
  it('find_contact_asset finds by name, email and serial number', async () => {
    expect((await run('find_contact_asset', { text: 'marta' })).contacts[0].name).toBe('Marta Puig');
    expect((await run('find_contact_asset', { text: 'AC-1187' })).assets[0].name).toBe('Autoclave SW8000');
    expect(await run('find_contact_asset', { text: 'zzzz' })).toMatchObject({ contacts: [], assets: [] });
  });
});

describe('FakeSalesforce', () => {
  it('refuses calls without an actor', async () => {
    await expect(new FakeSalesforce().searchCases(null, { text: 'x', limit: 1 })).rejects.toMatchObject({ status: 403 });
  });
});
