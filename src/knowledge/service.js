import { createHash } from 'node:crypto';
import { splitText } from './chunker.js';
import { hasScope, normalizeScope } from './scope.js';

export class KnowledgeError extends Error {}

const TEXT_MIN = 20;
const TEXT_MAX = 3_000_000;

/** Ingestion and search of the technical knowledge base (manuals, guides, parts lists, error tables, reports). */
export class KnowledgeService {
  #store;
  #embedder;

  constructor({ store, embedder }) {
    this.#store = store;
    this.#embedder = embedder;
  }

  /**
   * Stores a document as a DRAFT: nothing is searched until an administrator approves it (approve()).
   * The scope is mandatory: without it the document would answer for every equipment.
   */
  async ingest({ title, docType, language = 'es', version = null, sourceUrl = null, scope, text, createdBy = null }) {
    const s = normalizeScope(scope);
    if (!hasScope(s)) throw new KnowledgeError('Indica a qué equipo aplica el documento (familia, grupo, serie o modelo).');
    if (!String(title ?? '').trim() || !String(docType ?? '').trim()) throw new KnowledgeError('Faltan el título o el tipo de documento.');
    const body = String(text ?? '');
    if (body.trim().length < TEXT_MIN) throw new KnowledgeError('El documento no tiene texto.');
    if (body.length > TEXT_MAX) throw new KnowledgeError('El documento es demasiado grande.');
    const contentHash = createHash('sha256').update(JSON.stringify([s, body])).digest('hex');
    const existing = await this.#store.findByHash(contentHash);
    if (existing) return { id: existing, duplicate: true, chunks: 0 };
    const chunks = splitText(body);
    const embeddings = await this.#embedder.embed(chunks);
    const id = await this.#store.addDocument({ title: String(title).trim().slice(0, 200), docType: String(docType).trim().slice(0, 60), language, version, sourceUrl, scope: s, contentHash, createdBy }, chunks, embeddings);
    return { id, duplicate: false, chunks: chunks.length };
  }

  approve(id, by) {
    return this.#store.setStatus(id, 'approved', by);
  }

  supersede(id) {
    return this.#store.setStatus(id, 'superseded');
  }

  list() {
    return this.#store.list();
  }

  /** `equipment`: the scope of the case's equipment (resolved by the server). Returns the passages, most relevant first. */
  async search({ query, equipment, limit = 5 }) {
    const eq = normalizeScope(equipment);
    if (!hasScope(eq)) throw new KnowledgeError('No se sabe de qué equipo es el caso.');
    const [embedding] = await this.#embedder.embed([String(query).slice(0, 500)]);
    return this.#store.search({ embedding, text: String(query).slice(0, 500), equipment: eq, limit });
  }
}
