/**
 * Tables of the knowledge base (pgvector). Applied only when RAG_ENABLED=true, with the owner role.
 * The `vector` extension must exist: on DigitalOcean it is created once with the cluster admin (CREATE EXTENSION vector;).
 * There is deliberately no approximate (HNSW) index: every search is filtered by equipment first, which leaves few chunks to compare exactly.
 */
export async function migrateKnowledge(db, { dimensions = 1536 } = {}) {
  if (!Number.isInteger(dimensions) || dimensions < 8 || dimensions > 2000) throw new Error('Dimensión de embeddings no válida.');
  const { rows } = await db.query("select 1 from pg_extension where extname = 'vector'");
  if (!rows.length) {
    try {
      await db.query('create extension if not exists vector');
    } catch {
      throw new Error('Falta la extensión vector de PostgreSQL. Créala una vez con el administrador del cluster: CREATE EXTENSION vector; (ver docs/rag.md).');
    }
  }
  await db.query(`
    create table if not exists knowledge_documents (
      id uuid primary key default gen_random_uuid(),
      title text not null,
      doc_type text not null,
      language text not null default 'es',
      version text,
      source_url text,
      source_ref text,
      subgroup text, family text, grp text, series text, model text,
      status text not null default 'draft' check (status in ('indexing', 'draft', 'approved', 'superseded')),
      content_hash text not null unique,
      created_by text,
      created_at timestamptz not null default now(),
      approved_by text,
      approved_at timestamptz,
      check (coalesce(subgroup, family, grp, series, model) is not null)
    );
    create index if not exists knowledge_documents_scope on knowledge_documents (family, series, model) where status = 'approved';
    create table if not exists knowledge_chunks (
      id bigserial primary key,
      document_id uuid not null references knowledge_documents(id) on delete cascade,
      chunk_index integer not null,
      content text not null,
      embedding vector(${dimensions}) not null,
      tsv tsvector generated always as (to_tsvector('spanish', content)) stored,
      unique (document_id, chunk_index)
    );
    create index if not exists knowledge_chunks_tsv on knowledge_chunks using gin (tsv);
  `);
}
