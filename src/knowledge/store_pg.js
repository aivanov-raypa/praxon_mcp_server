import { SCOPE_FIELDS, levelName, normalizeScope } from './scope.js';

/** pgvector text format. Always passed as a bound parameter, never concatenated. */
export const toVector = (v) => `[${v.join(',')}]`;

const COLUMN = { subgroup: 'subgroup', family: 'family', group: 'grp', series: 'series', model: 'model' };

/**
 * PostgreSQL (pgvector) knowledge store. The scope filter is a hard SQL condition applied BEFORE comparing vectors, so the
 * comparison is an exact scan over the few chunks of that equipment (no approximate index, no filtered-index surprises).
 * Only `approved` documents are ever returned. Ranking = reciprocal rank fusion of the vector order and the Spanish text order,
 * plus a small boost for the more specific document (the same formula as store_memory.js).
 */
export class PgKnowledgeStore {
  #db;

  constructor(db) {
    this.#db = db;
  }

  async findByHash(hash) {
    const { rows } = await this.#db.query('select id from knowledge_documents where content_hash = $1', [hash]);
    return rows[0]?.id ?? null;
  }

  async addDocument(meta, chunks, embeddings) {
    const { rows } = await this.#db.query(
      `insert into knowledge_documents (title, doc_type, language, version, source_url, subgroup, family, grp, series, model, content_hash, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [meta.title, meta.docType, meta.language, meta.version ?? null, meta.sourceUrl ?? null, ...SCOPE_FIELDS.map((f) => meta.scope[f]), meta.contentHash, meta.createdBy ?? null],
    );
    const id = rows[0].id;
    try {
      for (let i = 0; i < chunks.length; i++) {
        await this.#db.query('insert into knowledge_chunks (document_id, chunk_index, content, embedding) values ($1,$2,$3,$4::vector)', [id, i, chunks[i], toVector(embeddings[i])]);
      }
    } catch (err) {
      await this.#db.query('delete from knowledge_documents where id = $1', [id]).catch(() => {}); // no half-indexed document
      throw err;
    }
    return id;
  }

  async setStatus(id, status, by) {
    const { rowCount } = await this.#db.query(
      `update knowledge_documents set status = $2, approved_by = case when $2 = 'approved' then $3 else approved_by end,
         approved_at = case when $2 = 'approved' then now() else approved_at end where id = $1`,
      [id, status, by ?? null],
    );
    return rowCount > 0;
  }

  async list() {
    const { rows } = await this.#db.query('select id, title, doc_type, version, language, status, subgroup, family, grp, series, model from knowledge_documents order by created_at desc limit 500');
    return rows.map((r) => ({ id: r.id, title: r.title, docType: r.doc_type, version: r.version, language: r.language, status: r.status, scope: normalizeScope({ subgroup: r.subgroup, family: r.family, group: r.grp, series: r.series, model: r.model }) }));
  }

  async search({ embedding, text, equipment, limit }) {
    const where = SCOPE_FIELDS.map((f, i) => `(d.${COLUMN[f]} is null or lower(d.${COLUMN[f]}) = lower($${i + 3}))`).join(' and ');
    const { rows } = await this.#db.query(
      `with q as (select $1::vector as v, plainto_tsquery('spanish', $2) as t),
       scored as (
         select c.id, c.chunk_index, c.content, d.id as document_id, d.title, d.doc_type, d.version, d.language, d.source_url,
                d.subgroup, d.family, d.grp, d.series, d.model,
                case when d.model is not null then 5 when d.series is not null then 4 when d.grp is not null then 3 when d.family is not null then 2 else 1 end as spec,
                row_number() over (order by c.embedding <=> q.v) as rv,
                case when c.tsv @@ q.t then row_number() over (partition by (c.tsv @@ q.t) order by ts_rank(c.tsv, q.t) desc) end as rt
           from knowledge_chunks c join knowledge_documents d on d.id = c.document_id, q
          where d.status = 'approved' and ${where})
       select *, 1.0 / (60 + rv) + coalesce(1.0 / (60 + rt), 0) + 0.003 * spec as score from scored order by score desc limit $8`,
      [toVector(embedding), text, ...SCOPE_FIELDS.map((f) => equipment[f] ?? null), limit],
    );
    return rows.map((r) => {
      const scope = normalizeScope({ subgroup: r.subgroup, family: r.family, group: r.grp, series: r.series, model: r.model });
      return { score: Number(r.score), content: r.content, chunkIndex: r.chunk_index, documentId: r.document_id, title: r.title, docType: r.doc_type, version: r.version, language: r.language, sourceUrl: r.source_url, level: levelName(scope), scope };
    });
  }
}
