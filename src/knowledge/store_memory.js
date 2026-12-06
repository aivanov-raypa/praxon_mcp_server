import { randomUUID } from 'node:crypto';
import { applies, levelName, specificity } from './scope.js';

const words = (t) => new Set(String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) ?? []);
const cosine = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

/**
 * In-memory knowledge store: same contract and same ranking as the PostgreSQL one (store_pg.js). Used in tests and development.
 * Ranking: reciprocal rank fusion of the vector order and the text order, plus a small boost for the more specific document.
 */
export class MemoryKnowledgeStore {
  #docs = new Map();
  #chunks = [];

  async findByHash(hash) {
    return [...this.#docs.values()].find((d) => d.contentHash === hash)?.id ?? null;
  }

  async addDocument(meta, chunks, embeddings) {
    const id = randomUUID();
    this.#docs.set(id, { ...meta, id, status: 'draft' });
    chunks.forEach((content, i) => this.#chunks.push({ documentId: id, index: i, content, embedding: embeddings[i] }));
    return id;
  }

  async setStatus(id, status, by) {
    const d = this.#docs.get(id);
    if (!d) return false;
    d.status = status;
    d.approvedBy = by;
    return true;
  }

  async list() {
    return [...this.#docs.values()].map(({ id, title, docType, version, language, status, scope }) => ({ id, title, docType, version, language, status, scope }));
  }

  async search({ embedding, text, equipment, limit }) {
    const candidates = this.#chunks.filter((c) => {
      const d = this.#docs.get(c.documentId);
      return d.status === 'approved' && applies(d.scope, equipment);
    });
    const byVector = [...candidates].sort((a, b) => cosine(b.embedding, embedding) - cosine(a.embedding, embedding));
    const q = words(text);
    const hits = (c) => [...words(c.content)].filter((w) => q.has(w)).length;
    const byText = candidates.filter((c) => hits(c) > 0).sort((a, b) => hits(b) - hits(a));
    return candidates
      .map((c) => {
        const d = this.#docs.get(c.documentId);
        const rv = byVector.indexOf(c) + 1;
        const rt = byText.indexOf(c) + 1;
        const score = 1 / (60 + rv) + (rt ? 1 / (60 + rt) : 0) + 0.003 * specificity(d.scope);
        return { score, content: c.content, chunkIndex: c.index, documentId: d.id, title: d.title, docType: d.docType, version: d.version, language: d.language, sourceUrl: d.sourceUrl, level: levelName(d.scope), scope: d.scope };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
