import type { Config } from '../config';
import type { Logger } from '../logger';
import type { AiServices } from './types';
import { FakeEmbedder } from './fake-embedder';
import { GroqLlm } from './groq';
import { configureModelRuntime, LocalEmbedder, LocalReranker } from './local-models';

export function createAiServices(config: Config, logger: Logger): AiServices {
  configureModelRuntime({ modelsDir: config.MODELS_DIR, allowDownload: config.MODELS_ALLOW_DOWNLOAD });

  const embedder =
    config.EMBEDDINGS_PROVIDER === 'fake'
      ? new FakeEmbedder(config.embeddingDimensions)
      : new LocalEmbedder(config.EMBEDDING_MODEL, config.embeddingDimensions);

  const reranker =
    config.RERANKER_ENABLED && config.EMBEDDINGS_PROVIDER !== 'fake' ? new LocalReranker(config.RERANKER_MODEL) : null;

  let llm = null;
  if (config.GROQ_API_KEY) {
    llm = new GroqLlm({
      apiKey: config.GROQ_API_KEY,
      baseURL: config.GROQ_BASE_URL,
      timeoutMs: config.GROQ_TIMEOUT_MS,
      reasoningEffort: config.GROQ_REASONING_EFFORT,
      logger,
    });
  } else {
    logger.error('GROQ_API_KEY is not set: documents can be uploaded and indexed, but questions cannot be answered');
  }
  return { embedder, reranker, llm };
}

/** Load model weights before serving traffic, so the first question isn't slow. */
export async function warmupAi(ai: AiServices, logger: Logger): Promise<void> {
  const started = Date.now();
  await ai.embedder.warmup();
  await ai.reranker?.warmup();
  logger.info(
    { ms: Date.now() - started, embedder: ai.embedder.model, reranker: ai.reranker?.model ?? null },
    'models ready',
  );
}
