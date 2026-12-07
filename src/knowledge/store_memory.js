import { randomUUID } from 'node:crypto';
import { RRF_K, SPECIFICITY_WEIGHT, applies, levelName, specificity } from './scope.js';

const words = (t) => new Set(String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) ?? []);
const cosine = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

/**
 * In-memory knowledge store: same contract and an equivalent (not identical: no stemming or stopwords) ranking as the PostgreSQL one (store_pg.js). Used in tests and development.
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
    if (!d || !(status === 'approved' ? d.status === 'draft' : d.status !== 'superseded')) return false; // draft -> approved -> superseded, never back
    d.status = status;
    d.approvedBy = by;
    return true;
  }

  /** First passages of a document, for the administrator's review before approving it. */
  async preview(id, count = 3) {
    if (!this.#docs.has(id)) return null;
    return this.#chunks.filter((c) => c.documentId === id).slice(0, count).map((c) => c.content);
  }

  async approveDrafts(docType, by) {
    const drafts = [...this.#docs.values()].filter((d) => d.status === 'draft' && d.docType === docType);
    for (const d of drafts) Object.assign(d, { status: 'approved', approvedBy: by });
    return drafts.length;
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
        const score = 1 / (RRF_K + rv) + (rt ? 1 / (RRF_K + rt) : 0) + SPECIFICITY_WEIGHT * specificity(d.scope);
        return { score, content: c.content, chunkIndex: c.index, documentId: d.id, title: d.title, docType: d.docType, version: d.version, language: d.language, sourceUrl: d.sourceUrl, sourceRef: d.sourceRef ?? null, level: levelName(d.scope), scope: d.scope };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
