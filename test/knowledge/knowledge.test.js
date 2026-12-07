import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { splitText } from '../../src/knowledge/chunker.js';
import { FakeEmbedder, OpenAIEmbedder } from '../../src/knowledge/embedder.js';
import { applies, hasScope, levelName, normalizeScope, specificity } from '../../src/knowledge/scope.js';
import { KnowledgeError, KnowledgeService } from '../../src/knowledge/service.js';
import { MemoryKnowledgeStore } from '../../src/knowledge/store_memory.js';
import { PgKnowledgeStore, toVector } from '../../src/knowledge/store_pg.js';
import { migrateKnowledge } from '../../src/db/knowledge_schema.js';

const SW9000 = { subgroup: 'EQUIPMENT', family: 'STERILIZATION', group: 'AUTOCLAVES', series: 'SW9000', model: 'SW9000-250' };
const SW8000 = { subgroup: 'EQUIPMENT', family: 'STERILIZATION', group: 'AUTOCLAVES', series: 'SW8000', model: 'SW8000-200' };

describe('scope', () => {
  it('a document applies when every field it sets equals the equipment; an empty field means any', () => {
    expect(applies(normalizeScope({ family: 'sterilization' }), SW9000)).toBe(true); // case-insensitive
    expect(applies(normalizeScope({ series: 'SW9000' }), SW9000)).toBe(true);
    expect(applies(normalizeScope({ series: 'SW9000' }), SW8000)).toBe(false);
    expect(applies(normalizeScope({ series: 'SW9000', model: 'SW9000-300' }), SW9000)).toBe(false);
    expect(applies(normalizeScope({ model: 'SW9000-250' }), { family: 'STERILIZATION' })).toBe(false); // equipment without model
  });
  it('requires at least one field and ranks model over series over family', () => {
    expect(hasScope(normalizeScope({}))).toBe(false);
    expect(hasScope(normalizeScope({ family: '  ' }))).toBe(false);
    expect(specificity(normalizeScope({ model: 'X' }))).toBeGreaterThan(specificity(normalizeScope({ series: 'X' })));
    expect(levelName(normalizeScope({ family: 'A', series: 'B' }))).toBe('series');
  });
});

describe('splitText', () => {
  it('groups paragraphs up to the maximum and cuts a long paragraph with overlap', () => {
    expect(splitText('uno\n\ndos\n\ntres', { max: 100 })).toEqual(['uno\n\ndos\n\ntres']);
    expect(splitText('a'.repeat(60) + '\n\n' + 'b'.repeat(60), { max: 100 })).toHaveLength(2);
    const long = splitText('x'.repeat(250), { max: 100, overlap: 20 });
    expect(long.length).toBeGreaterThan(2);
    expect(long.every((c) => c.length <= 100)).toBe(true);
    expect(splitText('   \n\n  ')).toEqual([]);
  });
});

const make = () => new KnowledgeService({ store: new MemoryKnowledgeStore(), embedder: new FakeEmbedder({ dimensions: 128 }) });
const doc = (over) => ({ title: 'Manual', docType: 'manual', text: 'Para rearmar el termostato de seguridad pulse el botón de reset situado tras el panel.', scope: { series: 'SW9000' }, ...over });

describe('KnowledgeService', () => {
  it('refuses a document without scope, title or text', async () => {
    const k = make();
    await expect(k.ingest(doc({ scope: {} }))).rejects.toBeInstanceOf(KnowledgeError);
    await expect(k.ingest(doc({ title: ' ' }))).rejects.toBeInstanceOf(KnowledgeError);
    await expect(k.ingest(doc({ text: 'corto' }))).rejects.toBeInstanceOf(KnowledgeError);
  });
  it('a new document is a draft: nothing is found until it is approved, and a superseded one disappears', async () => {
    const k = make();
    const { id } = await k.ingest(doc());
    expect(await k.search({ query: 'rearmar termostato', equipment: SW9000 })).toEqual([]);
    await k.approve(id, 'admin');
    expect(await k.search({ query: 'rearmar termostato', equipment: SW9000 })).toHaveLength(1);
    await k.supersede(id);
    expect(await k.search({ query: 'rearmar termostato', equipment: SW9000 })).toEqual([]);
  });
  it('the same topic gives each equipment its own procedure, never the other one', async () => {
    const k = make();
    const a = await k.ingest(doc({ title: 'Manual SW9000', text: 'Rearmar el termostato de seguridad del SW9000: pulse reset en el panel trasero.', scope: { series: 'SW9000' } }));
    const b = await k.ingest(doc({ title: 'Manual SW8000', text: 'Rearmar el termostato de seguridad del SW8000: abra la tapa lateral y pulse el rearme manual.', scope: { series: 'SW8000' } }));
    await k.approve(a.id);
    await k.approve(b.id);
    const for9000 = await k.search({ query: 'rearmar termostato de seguridad', equipment: SW9000 });
    expect(for9000.map((r) => r.title)).toEqual(['Manual SW9000']);
    const for8000 = await k.search({ query: 'rearmar termostato de seguridad', equipment: SW8000 });
    expect(for8000.map((r) => r.title)).toEqual(['Manual SW8000']);
  });
  it('a model document outranks a family guide of the same relevance, and says at which level it applies', async () => {
    const k = make();
    const text = 'El error E42 indica que la temperatura de esterilización no se alcanza.';
    const fam = await k.ingest(doc({ title: 'Guía de familia', text, scope: { family: 'STERILIZATION' } }));
    const mod = await k.ingest(doc({ title: 'Manual del modelo', text, scope: { model: 'SW9000-250' } }));
    await k.approve(fam.id);
    await k.approve(mod.id);
    const r = await k.search({ query: 'error E42', equipment: SW9000 });
    expect(r.map((x) => [x.title, x.level])).toEqual([['Manual del modelo', 'model'], ['Guía de familia', 'family']]);
  });
  it('only moves forward: draft -> approved -> superseded, never back', async () => {
    const k = make();
    const { id } = await k.ingest(doc());
    expect(await k.supersede(id)).toBe(true); // a draft can be discarded
    expect(await k.approve(id, 'admin')).toBe(false); // a retired document is not resurrected
    const { id: id2 } = await k.ingest(doc({ title: 'Otro', text: 'Otro texto distinto del manual, también largo.' }));
    expect(await k.approve(id2, 'admin')).toBe(true);
    expect(await k.approve(id2, 'otro')).toBe(false); // approving twice does not overwrite who approved
  });
  it('rejects a bad document type or language', async () => {
    const k = make();
    await expect(k.ingest(doc({ docType: 'x' }))).rejects.toThrow(/Tipo/);
    await expect(k.ingest(doc({ language: 'español' }))).rejects.toThrow(/Idioma/);
  });
  it('a concurrent upload of the same content (unique violation) is a duplicate, not an error', async () => {
    const store = new MemoryKnowledgeStore();
    const real = store.addDocument.bind(store);
    let first = true;
    store.addDocument = async (...args) => { const id = await real(...args); if (first) { first = false; return id; } throw Object.assign(new Error('dup'), { code: '23505' }); };
    const k = new KnowledgeService({ store, embedder: new FakeEmbedder({ dimensions: 128 }) });
    const a = await k.ingest(doc());
    store.findByHash = async () => a.id;
    expect(await k.ingest(doc({ title: 'Mismo contenido', text: 'Otro cuerpo para forzar otro hash distinto del anterior.' }))).toMatchObject({ duplicate: true, id: a.id });
  });
  it('detects the same document ingested twice, and refuses to search without equipment', async () => {
    const k = make();
    const first = await k.ingest(doc());
    expect(await k.ingest(doc())).toMatchObject({ duplicate: true, id: first.id });
    await expect(k.search({ query: 'x', equipment: {} })).rejects.toBeInstanceOf(KnowledgeError);
  });
});

describe('OpenAIEmbedder', () => {
  const ok = (n, dim) => ({ ok: true, status: 200, json: async () => ({ data: Array.from({ length: n }, (_, i) => ({ index: i, embedding: new Array(dim).fill(0.1) })) }) });
  it('sends the model and dimensions and returns the vectors', async () => {
    let body;
    const e = new OpenAIEmbedder({ apiKey: 'k', dimensions: 8, fetchImpl: async (_u, init) => ((body = JSON.parse(init.body)), ok(2, 8)) });
    expect(await e.embed(['a', 'b'])).toHaveLength(2);
    expect(body).toMatchObject({ model: 'text-embedding-3-small', dimensions: 8, input: ['a', 'b'] });
  });
  it('never passes on the error body and refuses vectors of another size', async () => {
    const bad = new OpenAIEmbedder({ apiKey: 'k', dimensions: 8, fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: 'invalid key sk-secret' }) }) });
    await expect(bad.embed(['a'])).rejects.toThrow(/401/);
    await expect(bad.embed(['a'])).rejects.not.toThrow(/sk-secret/);
    const wrong = new OpenAIEmbedder({ apiKey: 'k', dimensions: 8, fetchImpl: async () => ok(1, 4) });
    await expect(wrong.embed(['a'])).rejects.toThrow(/dimensión/);
  });
});

describe('PgKnowledgeStore (SQL contract; pgvector itself is checked on the real database with `knowledge check`)', () => {
  const recorder = () => {
    const calls = [];
    return { calls, query: async (sql, params) => (calls.push({ sql, params }), { rows: [{ id: 'doc-1', score: '0.03', content: 'c', chunk_index: 0, document_id: 'doc-1', title: 't', doc_type: 'manual', version: null, language: 'es', source_url: null, subgroup: null, family: null, grp: null, series: 'SW9000', model: null }], rowCount: 1 }) };
  };
  it('searches with bound parameters, only approved documents and the equipment scope as a hard filter', async () => {
    const db = recorder();
    const r = await new PgKnowledgeStore(db).search({ embedding: [0.5, 0.25], text: "rearmar'; drop table x;--", equipment: SW9000, limit: 5 });
    const { sql, params } = db.calls[0];
    expect(sql).toContain("d.status = 'approved'");
    expect(sql).not.toContain('drop table');
    expect(params[0]).toBe('[0.5,0.25]');
    expect(params[1]).toBe("rearmar'; drop table x;--");
    expect(params.slice(2, 7)).toEqual(['EQUIPMENT', 'STERILIZATION', 'AUTOCLAVES', 'SW9000', 'SW9000-250']);
    expect(params[7]).toBe(5);
    expect(r[0]).toMatchObject({ level: 'series', title: 't' });
  });
  it('a failed chunk insert removes the half-indexed document', async () => {
    const calls = [];
    const db = { query: async (sql) => (calls.push(sql), sql.includes('knowledge_chunks') ? Promise.reject(new Error('boom')) : { rows: [{ id: 'd1' }], rowCount: 1 }) };
    await expect(new PgKnowledgeStore(db).addDocument({ title: 't', docType: 'm', language: 'es', scope: normalizeScope({ series: 'S' }), contentHash: 'h' }, ['a'], [[1]])).rejects.toThrow('boom');
    expect(calls.at(-1)).toContain('delete from knowledge_documents');
  });
  it('toVector uses the pgvector text format', () => {
    expect(toVector([1, 2.5, -3])).toBe('[1,2.5,-3]');
  });
  it('the schema step says how to create the extension when it is missing', async () => {
    const db = new PGlite();
    await expect(migrateKnowledge(db)).rejects.toThrow(/CREATE EXTENSION vector/);
    await expect(migrateKnowledge(db, { dimensions: 4 })).rejects.toThrow(/Dimensión/);
    await db.close();
  });
});
