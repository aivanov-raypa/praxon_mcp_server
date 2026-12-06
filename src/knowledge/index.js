import { FakeEmbedder, OpenAIEmbedder } from './embedder.js';
import { KnowledgeService } from './service.js';
import { PgKnowledgeStore } from './store_pg.js';

/** The knowledge base as configured: PostgreSQL store and the embeddings model of the environment. */
export function createKnowledge({ db, config }) {
  const embedder =
    config.EMBEDDINGS_PROVIDER === 'fake'
      ? new FakeEmbedder({ dimensions: config.EMBEDDING_DIMENSIONS })
      : new OpenAIEmbedder({ apiKey: config.OPENAI_API_KEY, model: config.EMBEDDING_MODEL, dimensions: config.EMBEDDING_DIMENSIONS });
  return new KnowledgeService({ store: new PgKnowledgeStore(db), embedder });
}
