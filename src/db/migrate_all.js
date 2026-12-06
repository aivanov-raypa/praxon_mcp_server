import { migrateKnowledge } from './knowledge_schema.js';
import { migrate } from './schema.js';

/** The whole schema: the base one always, the knowledge base (pgvector) only when RAG_ENABLED. */
export async function migrateAll(db, config) {
  await migrate(db);
  if (config.RAG_ENABLED) await migrateKnowledge(db, { dimensions: config.EMBEDDING_DIMENSIONS });
}
