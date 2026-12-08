import { describe, expect, it, vi } from 'vitest';
import { createSalesforceConnector } from '../../src/connectors/salesforce/index.js';
import { FakeSalesforce } from '../../src/connectors/salesforce/fake.js';
import { HttpSalesforce } from '../../src/connectors/salesforce/http_client.js';
import { enlacesTools } from '../../src/connectors/myraypa/tools/enlaces.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { modelBlockSchema, parseBlocks } from '../../src/engine/blocks.js';
import { loadConfig } from '../../src/config.js';

const CASE = '500xx0000000001AAA';
const sf = { session: { org: '00Dxx0000000001', user: '005xx0000000001', id: 's1' } };
const registry = (client) => new ToolRegistry().registerConnector(createSalesforceConnector({ client }));

describe('Salesforce record links', () => {
  it('open_record returns a registro block with the server-built https link', async () => {
    const t = registry(new FakeSalesforce()).get('salesforce_open_record');
    const out = await t.execute(t.input.parse({ objectType: 'Case', id: CASE, titulo: 'Caso 00036958\nFallo' }), sf);
    expect(out.listo).toBe(true);
    const { blocks } = parseBlocks(out._bloques);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ tipo: 'registro', objeto: 'Caso', titulo: 'Caso 00036958 Fallo' });
    expect(blocks[0].enlace).toBe(`https://raypa.my.salesforce.com/lightning/r/Case/${CASE}/view`);
  });

  it('texto becomes the anchor; the model cannot write enlace or ancla itself', async () => {
    const t = registry(new FakeSalesforce()).get('salesforce_open_record');
    const out = await t.execute(t.input.parse({ objectType: 'Case', id: CASE, texto: '00036958' }), sf);
    expect(parseBlocks(out._bloques).blocks[0].ancla).toBe('00036958');
    const m = modelBlockSchema.safeParse({ tipo: 'registro', objeto: 'Caso', titulo: 'x', enlace: 'https://evil.example', ancla: 'y' });
    expect(m.success && 'enlace' in m.data).toBe(false);
    expect(m.success && 'ancla' in m.data).toBe(false);
  });

  it('only accepts the closed list of objects and valid ids', () => {
    const t = registry(new FakeSalesforce()).get('salesforce_open_record');
    expect(() => t.input.parse({ objectType: 'User', id: CASE })).toThrow();
    expect(() => t.input.parse({ objectType: 'Case', id: "x'; DROP" })).toThrow();
  });

  it('the real client builds the link from the user instance and makes no request', async () => {
    const fetchImpl = vi.fn();
    const oauth = { accessToken: vi.fn(async () => ({ token: 't', instanceUrl: 'https://raypa.my.salesforce.com' })) };
    const c = new HttpSalesforce({ oauth, fetchImpl });
    const r = await c.recordUrl({ org: 'o', user: 'u' }, { objectType: 'Quote', id: CASE });
    expect(r.url).toBe(`https://raypa.my.salesforce.com/lightning/r/Quote/${CASE}/view`);
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(c.recordUrl({ org: 'o', user: 'u' }, { objectType: 'User', id: CASE })).rejects.toThrow();
  });

  it('a created record carries its link, and a link failure never fails the write', async () => {
    const client = new FakeSalesforce();
    client.createCaseOpportunity = vi.fn(async () => ({ id: '006xx0000000001AAA', name: 'Opp' }));
    let t = registry(client).get('salesforce_create_case_opportunity');
    let out = await t.execute(t.input.parse({ caseId: CASE }), sf);
    expect(out._bloques[0].enlace).toContain('/lightning/r/Opportunity/006xx0000000001AAA/view');
    client.recordUrl = vi.fn(async () => { throw new Error('boom'); });
    t = registry(client).get('salesforce_create_case_opportunity');
    out = await t.execute(t.input.parse({ caseId: CASE }), sf);
    expect(out.ok).toBe(true);
    expect(out._bloques[0].enlace).toBeUndefined();
  });
});

describe('MyRAYPA ticket links', () => {
  const tpl = 'https://myraypa.example.com/tickets/{id}';
  it('is not offered without the template', () => {
    expect(enlacesTools({})).toEqual([]);
  });
  it('builds the link and rejects odd ids', async () => {
    const [t] = enlacesTools({ ticketUrl: tpl });
    const ok = await t.execute(t.input.parse({ id: 'abc-123', titulo: 'Ticket uno' }), {});
    expect(parseBlocks(ok._bloques).blocks[0]).toMatchObject({ objeto: 'Ticket', enlace: 'https://myraypa.example.com/tickets/abc-123' });
    const bad = await t.execute(t.input.parse({ id: '../x?y' }), {});
    expect(bad.listo).toBe(false);
  });
  it('the config only accepts an https template with {id}', () => {
    const base = { PRAXON_TOKEN: 'x'.repeat(32) };
    expect(() => loadConfig({ ...base, MYRAYPA_TICKET_URL: 'http://x.com/{id}' })).toThrow(/MYRAYPA_TICKET_URL/);
    expect(() => loadConfig({ ...base, MYRAYPA_TICKET_URL: 'https://x.com/t' })).toThrow(/MYRAYPA_TICKET_URL/);
    expect(loadConfig({ ...base, MYRAYPA_TICKET_URL: 'https://x.com/t/{id}' }).MYRAYPA_TICKET_URL).toBe('https://x.com/t/{id}');
  });
});
