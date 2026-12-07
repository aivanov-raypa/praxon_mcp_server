import { RRF_K, SCOPE_FIELDS, SPECIFICITY_WEIGHT, levelName, normalizeScope } from './scope.js';

/** pgvector text format. Always passed as a bound parameter, never concatenated. */
export const toVector = (v) => `[${v.join(',')}]`;

const COLUMN = { subgroup: 'subgroup', family: 'family', group: 'grp', series: 'series', model: 'model' };

/**
 * PostgreSQL (pgvector) knowledge store. The scope filter is a hard SQL condition applied BEFORE comparing vectors, so the
 * comparison is an exact scan over the few chunks of that equipment (no approximate index, no filtered-index surprises).
 * Only `approved` documents are ever returned. Ranking = reciprocal rank fusion of the vector order and the Spanish text order,
 * plus a small boost for the more specific document (the same constants as store_memory.js, in scope.js). The text side matches ANY word of the question (OR), like the memory store;
 * the memory store has no stemming or stopwords, so the two are equivalent but not identical: the real ranking is checked with `knowledge check` and real documents.
 */
export class PgKnowledgeStore {
  #db;

  constructor(db) {
    this.#db = db;
  }

  async findByHash(hash) {
    const { rows } = await this.#db.query("select id from knowledge_documents where content_hash = $1 and status <> 'indexing'", [hash]);
    return rows[0]?.id ?? null;
  }

  async addDocument(meta, chunks, embeddings) {
    // A document is 'indexing' until ALL its chunks are in; a leftover of a crashed upload of the same content is replaced.
    await this.#db.query("delete from knowledge_documents where content_hash = $1 and status = 'indexing'", [meta.contentHash]);
    const { rows } = await this.#db.query(
      `insert into knowledge_documents (title, doc_type, language, version, source_url, subgroup, family, grp, series, model, content_hash, created_by, source_ref, status)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'indexing') returning id`,
      [meta.title, meta.docType, meta.language, meta.version ?? null, meta.sourceUrl ?? null, ...SCOPE_FIELDS.map((f) => meta.scope[f]), meta.contentHash, meta.createdBy ?? null, meta.sourceRef ?? null],
    );
    const id = rows[0].id;
    try {
      for (let i = 0; i < chunks.length; i++) {
        await this.#db.query('insert into knowledge_chunks (document_id, chunk_index, content, embedding) values ($1,$2,$3,$4::vector)', [id, i, chunks[i], toVector(embeddings[i])]);
      }
      await this.#db.query("update knowledge_documents set status = 'draft' where id = $1", [id]);
    } catch (err) {
      await this.#db.query('delete from knowledge_documents where id = $1', [id]).catch(() => {}); // no half-indexed document
      throw err;
    }
    return id;
  }

  async setStatus(id, status, by) {
    const { rowCount } = await this.#db.query(
      `update knowledge_documents set status = $2, approved_by = case when $2 = 'approved' then $3 else approved_by end,
         approved_at = case when $2 = 'approved' then now() else approved_at end
       where id = $1 and (($2 = 'approved' and status = 'draft') or ($2 = 'superseded' and status in ('draft', 'approved')))`,
      [id, status, by ?? null],
    );
    return rowCount > 0;
  }

  /** First passages of a document, for the administrator's review before approving it. */
  async preview(id, count = 3) {
    const { rows } = await this.#db.query('select content from knowledge_chunks where document_id = $1 order by chunk_index limit $2', [id, count]);
    return rows.length ? rows.map((r) => r.content) : null;
  }

  /** Approves every draft of a type (history indexed in bulk, after sampling). Returns how many. */
  async approveDrafts(docType, by) {
    const { rowCount } = await this.#db.query("update knowledge_documents set status = 'approved', approved_by = $2, approved_at = now() where status = 'draft' and doc_type = $1", [docType, by ?? null]);
    return rowCount;
  }

  async list() {
    const { rows } = await this.#db.query("select id, title, doc_type, version, language, status, subgroup, family, grp, series, model from knowledge_documents where status <> 'indexing' order by created_at desc limit 500");
    return rows.map((r) => ({ id: r.id, title: r.title, docType: r.doc_type, version: r.version, language: r.language, status: r.status, scope: normalizeScope({ subgroup: r.subgroup, family: r.family, group: r.grp, series: r.series, model: r.model }) }));
  }

  async search({ embedding, text, equipment, limit }) {
    const where = SCOPE_FIELDS.map((f, i) => `(d.${COLUMN[f]} is null or lower(d.${COLUMN[f]}) = lower($${i + 3}))`).join(' and ');
    const { rows } = await this.#db.query(
      `with q as (select $1::vector as v, replace(plainto_tsquery('spanish', $2)::text, '&', '|')::tsquery as t),
       scored as (
         select c.id, c.chunk_index, c.content, d.id as document_id, d.title, d.doc_type, d.version, d.language, d.source_url, d.source_ref,
                d.subgroup, d.family, d.grp, d.series, d.model,
                case when d.model is not null then 5 when d.series is not null then 4 when d.grp is not null then 3 when d.family is not null then 2 else 1 end as spec,
                row_number() over (order by c.embedding <=> q.v) as rv,
                case when c.tsv @@ q.t then row_number() over (partition by (c.tsv @@ q.t) order by ts_rank(c.tsv, q.t) desc) end as rt
           from knowledge_chunks c join knowledge_documents d on d.id = c.document_id, q
          where d.status = 'approved' and ${where})
       select *, 1.0 / (${RRF_K} + rv) + coalesce(1.0 / (${RRF_K} + rt), 0) + ${SPECIFICITY_WEIGHT} * spec as score from scored order by score desc limit $8`,
      [toVector(embedding), text, ...SCOPE_FIELDS.map((f) => equipment[f] ?? null), limit],
    );
    return rows.map((r) => {
      const scope = normalizeScope({ subgroup: r.subgroup, family: r.family, group: r.grp, series: r.series, model: r.model });
      return { score: Number(r.score), content: r.content, chunkIndex: r.chunk_index, documentId: r.document_id, title: r.title, docType: r.doc_type, version: r.version, language: r.language, sourceUrl: r.source_url, sourceRef: r.source_ref, level: levelName(scope), scope };
    });
  }
}
