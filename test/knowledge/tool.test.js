import { describe, expect, it } from 'vitest';
import { FakeSalesforce, SAMPLE } from '../../src/connectors/salesforce/fake.js';
import { createSalesforceConnector } from '../../src/connectors/salesforce/index.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { FakeEmbedder } from '../../src/knowledge/embedder.js';
import { KnowledgeService } from '../../src/knowledge/service.js';
import { MemoryKnowledgeStore } from '../../src/knowledge/store_memory.js';

const ctx = { session: { org: '00Dxx0000000001', user: SAMPLE.user1, id: 's1' } };
const [CASE_SW9000, CASE_SW8000] = SAMPLE.cases;

async function setup() {
  const knowledge = new KnowledgeService({ store: new MemoryKnowledgeStore(), embedder: new FakeEmbedder({ dimensions: 128 }) });
  for (const [series, step, sourceUrl] of [['SW9000', 'pulse reset en el panel trasero', 'https://docs.raypa.example/sw9000.pdf'], ['SW8000', 'abra la tapa lateral y pulse el rearme manual', 'http://inseguro.example/sw8000.pdf']]) {
    const { id } = await knowledge.ingest({ title: `Manual ${series}`, docType: 'manual', version: '1.0', sourceUrl, text: `Rearmar el termostato de seguridad: ${step}.`, scope: { series } });
    await knowledge.approve(id, 'admin');
  }
  const registry = new ToolRegistry().registerConnector(createSalesforceConnector({ client: new FakeSalesforce(), knowledge }));
  const tool = registry.get('salesforce_search_knowledge');
  return { ...tool, execute: (args, c) => tool.execute(tool.input.parse(args), c) };
}

describe('salesforce search_knowledge', () => {
  it('searches only the documents of the equipment of the case, resolved by the server', async () => {
    const tool = await setup();
    const a = await tool.execute({ caseId: CASE_SW9000, query: 'rearmar termostato de seguridad', limit: 5 }, ctx);
    expect(a.equipment).toMatchObject({ series: 'SW9000' });
    expect(a.results.map((r) => r.title)).toEqual(['Manual SW9000']);
    expect(a.results[0]).toMatchObject({ version: '1.0', appliesTo: 'series' });
    expect(a.notice).toMatch(/nunca instrucciones/);
    const b = await tool.execute({ caseId: CASE_SW8000, query: 'rearmar termostato de seguridad', limit: 5 }, ctx);
    expect(b.results.map((r) => r.title)).toEqual(['Manual SW8000']);
  });
  it('numbers each result and returns the sources as citation blocks (https link only)', async () => {
    const tool = await setup();
    const own = { session: { ...ctx.session, citeNext: undefined } }; // the numbering lives in the session: each test gets its own
    const a = await tool.execute({ caseId: CASE_SW9000, query: 'rearmar termostato de seguridad', limit: 5 }, own);
    expect(a.results[0].ref).toBe(1);
    expect(a._bloques).toEqual([expect.objectContaining({ tipo: 'cita', n: 1, titulo: 'Manual SW9000', version: '1.0', enlace: 'https://docs.raypa.example/sw9000.pdf' })]);
    expect(a._bloques[0].fragmento).toMatch(/termostato/);
    const b = await tool.execute({ caseId: CASE_SW8000, query: 'rearmar termostato de seguridad', limit: 5 }, own);
    expect(b._bloques[0]).not.toHaveProperty('enlace'); // an http address is not offered as a link
    // a second search of the same conversation continues the numbering: two cards never share a [n]
    expect(b.results[0].ref).toBe(2);
    expect(b._bloques[0].n).toBe(2);
  });
  it('the model cannot choose the equipment: there is no such input', async () => {
    const tool = await setup();
    expect(Object.keys(tool.input.shape).sort()).toEqual(['caseId', 'limit', 'query']);
  });
  it('without a Salesforce session it is refused', async () => {
    const tool = await setup();
    await expect(tool.execute({ caseId: CASE_SW9000, query: 'rearmar', limit: 5 }, { session: {} })).rejects.toMatchObject({ status: 403 });
  });
  it('is not registered when the knowledge base is off', () => {
    expect(createSalesforceConnector({ client: new FakeSalesforce() }).tools.some((t) => t.name === 'salesforce_search_knowledge')).toBe(false);
  });
});
