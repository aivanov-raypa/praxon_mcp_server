import { describe, expect, it } from 'vitest';
import { FakeSalesforce, SAMPLE } from '../../src/connectors/salesforce/fake.js';
import { createSalesforceConnector } from '../../src/connectors/salesforce/index.js';
import { anonymize } from '../../src/knowledge/anonymize.js';
import { FakeEmbedder } from '../../src/knowledge/embedder.js';
import { indexCases } from '../../src/knowledge/history.js';
import { KnowledgeService } from '../../src/knowledge/service.js';
import { MemoryKnowledgeStore } from '../../src/knowledge/store_memory.js';
import { ToolRegistry } from '../../src/tools/registry.js';

const make = () => new KnowledgeService({ store: new MemoryKnowledgeStore(), embedder: new FakeEmbedder({ dimensions: 128 }) });
async function* from(list) {
  yield* list;
}

describe('anonymize', () => {
  it('replaces the names the source knows, whole words only and longest first', () => {
    const out = anonymize('Ana García llamó. Ana dice que Anabel no sabe. Hospital Clínic confirma.', { names: ['Ana', 'Ana García', 'Hospital Clínic'] });
    expect(out).toBe('[PERSONA] llamó. [PERSONA] dice que Anabel no sabe. [PERSONA] confirma.');
  });
  it('removes emails, links, phones, tax ids, IBAN and card numbers but keeps technical data', () => {
    const out = anonymize('Contacto ana@clinic.es tel +34 612 345 678 o 93 123 45 67, NIF 12345678Z, CIF B12345678, IBAN ES91 2100 0418 4502 0005 1332, tarjeta 4111 1111 1111 1111, https://x.es/a?t=1. Error E42 a 134 °C, serie AC-2231, 3 bar.');
    expect(out).not.toMatch(/ana@|612|123 45 67|12345678|ES91|4111|https/);
    expect(out).toContain('E42 a 134 °C, serie AC-2231, 3 bar');
  });
  it('catches first names alone, tax ids with dots or lowercase, glued phones and accented emails', () => {
    const out = anonymize('Hola Ana, gracias. García Pérez. DNI 12.345.678-Z o 12345678z, cif b12345678, iban es9121000418450200051332, Tel.612345678, josé@x.es', { names: ['Ana García', 'Pérez'] });
    expect(out).not.toMatch(/Ana|García|Pérez|12\.345|12345678|b12345678|es91|612345678|josé/i);
  });
  it('cannot be stalled by a huge line or by thousands of blank lines', () => {
    const t = Date.now();
    anonymize('a'.repeat(5_000_000));
    anonymize('\n'.repeat(5_000_000));
    anonymize(`${'x@'.repeat(20_000)}`);
    expect(Date.now() - t).toBeLessThan(1500);
  });
  it('cuts quoted replies and signatures', () => {
    const out = anonymize('Cambiamos la junta.\n> mensaje anterior con datos\nEl lun, 5 dic 2026 escribió:\nresto citado\n');
    expect(out).toBe('Cambiamos la junta.');
    expect(anonymize('Solución: reset.\n-- \nJuan Pérez\nTel 600 00 00 00')).toBe('Solución: reset.');
  });
});

describe('indexCases', () => {
  const record = (over = {}) => ({ caseId: SAMPLE.cases[3], number: '00012250', subject: 'Calibración vencida de Hospital Clínic', description: 'Llama Ana García (ana@x.es).', diagnosis: 'Sin incidencias', resolution: 'Calibrado y certificado emitido.', scope: { series: 'SW8000' }, names: ['Ana García', 'Hospital Clínic'], ...over });
  it('indexes closed cases with equipment as anonymized drafts, and skips the rest', async () => {
    const knowledge = make();
    const r = await indexCases({ knowledge, source: from([record(), record({ caseId: 'x2', resolution: '' }), record({ caseId: 'x3', scope: {} }), record()]) });
    expect(r).toEqual({ indexed: 1, duplicates: 1, skipped: 2, failed: 0 });
    const [doc] = await knowledge.list();
    expect(doc).toMatchObject({ docType: 'historico', status: 'draft' });
    expect(doc.title).not.toMatch(/Clínic/);
    const [preview] = await knowledge.preview(doc.id);
    expect(preview).not.toMatch(/Ana|ana@|Clínic/);
    expect(preview).toContain('Calibrado y certificado emitido');
  });
  it('a failing case does not stop the batch, and is counted', async () => {
    let calls = 0;
    const knowledge = { ingest: async () => { if (++calls === 1) throw new Error('embeddings down'); return { id: 'x', duplicate: false }; } };
    const r = await indexCases({ knowledge, source: from([record(), record({ caseId: 'c9' })]) });
    expect(r).toEqual({ indexed: 1, duplicates: 0, skipped: 0, failed: 1 });
  });
});

describe('history passages are checked against the agent permissions', () => {
  const ctx = { session: { org: '00Dxx0000000001', user: SAMPLE.user1, id: 's1' } };
  it('shows a history passage only when the agent can read its case; fails closed otherwise', async () => {
    const knowledge = make();
    const text = 'Problema: el autoclave no alcanza la temperatura.\nSolución aplicada: sustituir la sonda de temperatura.';
    for (const [sourceRef, title] of [[SAMPLE.cases[0], 'Caso visible'], ['500000000000999AAA', 'Caso sin acceso'], [null, 'Sin referencia']]) {
      const { id } = await knowledge.ingest({ title, docType: 'historico', sourceRef, scope: { series: 'SW9000' }, text: `${text} ${title}` });
      await knowledge.approve(id, 'admin');
    }
    const client = new FakeSalesforce();
    const registry = new ToolRegistry().registerConnector(createSalesforceConnector({ client, knowledge }));
    const tool = registry.get('salesforce_search_knowledge');
    const r = await tool.execute(tool.input.parse({ caseId: SAMPLE.cases[0], query: 'autoclave temperatura sonda' }), ctx);
    expect(r.results.map((x) => x.title)).toEqual(['Caso visible']);
  });
});
