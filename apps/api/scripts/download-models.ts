/**
 * Download the embedding and reranking models into MODELS_DIR.
 * The Docker build runs this so containers start without network access to
 * Hugging Face and without a slow first request.
 */
import { loadConfig } from '../src/config';
import { createLogger } from '../src/logger';
import { configureModelRuntime, LocalEmbedder, LocalReranker } from '../src/ai/local-models';

const config = loadConfig({ ...process.env, DATABASE_URL: process.env.DATABASE_URL || 'postgres://unused' });
const logger = createLogger(config);
configureModelRuntime({ modelsDir: config.MODELS_DIR, allowDownload: true });

const started = Date.now();
await new LocalEmbedder(config.EMBEDDING_MODEL, config.embeddingDimensions).warmup();
if (config.RERANKER_ENABLED) await new LocalReranker(config.RERANKER_MODEL).warmup();
logger.info(
  {
    modelsDir: config.MODELS_DIR,
    embedder: config.EMBEDDING_MODEL,
    reranker: config.RERANKER_ENABLED ? config.RERANKER_MODEL : null,
    ms: Date.now() - started,
  },
  'models downloaded',
);
