import {
  AutoModelForSequenceClassification,
  AutoTokenizer,
  env,
  pipeline,
  type FeatureExtractionPipeline,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import type { Embedder, Reranker } from './types';
import { PriorityLock } from './scheduler';

/**
 * On-device models (ONNX via transformers.js). Document text never leaves our
 * infrastructure for indexing: only the handful of passages relevant to a
 * question are sent to the LLM provider, at question time.
 */
export function configureModelRuntime(opts: { modelsDir: string; allowDownload: boolean }): void {
  env.cacheDir = opts.modelsDir;
  env.allowRemoteModels = opts.allowDownload;
  env.allowLocalModels = true;
}

interface EmbeddingProfile {
  pooling: 'cls' | 'mean';
  queryPrefix: string;
  documentPrefix: string;
}

/** Retrieval prompts and pooling differ per model family. */
function profileFor(model: string): EmbeddingProfile {
  const m = model.toLowerCase();
  if (m.includes('bge') && m.includes('en')) {
    return {
      pooling: 'cls',
      queryPrefix: 'Represent this sentence for searching relevant passages: ',
      documentPrefix: '',
    };
  }
  if (m.includes('e5')) return { pooling: 'mean', queryPrefix: 'query: ', documentPrefix: 'passage: ' };
  if (m.includes('nomic')) {
    return { pooling: 'mean', queryPrefix: 'search_query: ', documentPrefix: 'search_document: ' };
  }
  if (m.includes('bge')) return { pooling: 'cls', queryPrefix: '', documentPrefix: '' };
  return { pooling: 'mean', queryPrefix: '', documentPrefix: '' };
}

/**
 * The models run on the API's own machine, so memory is the constraint, not
 * speed. Working memory grows with the batch, and ONNX Runtime's default CPU
 * arena keeps the biggest batch's memory until the process exits. Measured on
 * the production image with 2 CPUs, indexing 40 chunks of ~400 tokens and then
 * reranking 24 passages for each of 7 questions:
 *   batches of 16, arena on:   1.6 GB and still growing (killed at 1 GB)
 *   batches of 4, arena off:   peak about 430 MB; indexing about 20% slower,
 *                              questions just as fast
 */
const BATCH_SIZE = 4;
const SESSION_OPTIONS = { enableCpuMemArena: false };

export class LocalEmbedder implements Embedder {
  private extractor: Promise<FeatureExtractionPipeline> | null = null;
  private readonly lock = new PriorityLock();
  private readonly profile: EmbeddingProfile;

  constructor(
    readonly model: string,
    readonly dimensions: number,
  ) {
    this.profile = profileFor(model);
  }

  private load(): Promise<FeatureExtractionPipeline> {
    this.extractor ??= pipeline('feature-extraction', this.model, {
      dtype: 'q8',
      session_options: SESSION_OPTIONS,
    }).catch((err: unknown) => {
      this.extractor = null; // allow a retry on the next call
      throw err;
    }) as Promise<FeatureExtractionPipeline>;
    return this.extractor;
  }

  async warmup(): Promise<void> {
    const [v] = await this.run(['warm up'], 'high');
    if (v?.length !== this.dimensions) {
      throw new Error(
        `Embedding model ${this.model} produces ${v?.length}-d vectors; the schema expects ${this.dimensions}`,
      );
    }
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE).map((t) => this.profile.documentPrefix + t);
      out.push(...(await this.run(batch, 'low')));
    }
    return out;
  }

  async embedQuery(text: string): Promise<number[]> {
    const [v] = await this.run([this.profile.queryPrefix + text], 'high');
    if (!v) throw new Error('embedding failed');
    return v;
  }

  private async run(texts: string[], priority: 'high' | 'low'): Promise<number[][]> {
    const extractor = await this.load();
    return this.lock.run(priority, async () => {
      const tensor = await extractor(texts, { pooling: this.profile.pooling, normalize: true });
      return tensor.tolist() as number[][];
    });
  }
}

export class LocalReranker implements Reranker {
  private loaded: Promise<{ tokenizer: PreTrainedTokenizer; model: PreTrainedModel }> | null = null;
  private readonly lock = new PriorityLock();

  constructor(readonly model: string) {}

  private load() {
    this.loaded ??= Promise.all([
      AutoTokenizer.from_pretrained(this.model),
      AutoModelForSequenceClassification.from_pretrained(this.model, {
        dtype: 'q8',
        session_options: SESSION_OPTIONS,
      }),
    ])
      .then(([tokenizer, model]) => ({ tokenizer, model }))
      .catch((err: unknown) => {
        this.loaded = null;
        throw err;
      });
    return this.loaded;
  }

  async warmup(): Promise<void> {
    await this.score('warm up', ['warm up']);
  }

  async score(query: string, passages: string[]): Promise<number[]> {
    if (passages.length === 0) return [];
    const { tokenizer, model } = await this.load();
    return this.lock.run('high', async () => {
      const scores: number[] = [];
      for (let i = 0; i < passages.length; i += BATCH_SIZE) {
        const batch = passages.slice(i, i + BATCH_SIZE);
        const inputs = tokenizer(new Array<string>(batch.length).fill(query), {
          text_pair: batch,
          padding: true,
          truncation: true,
          max_length: 512,
        });
        const { logits } = (await model(inputs)) as { logits: { tolist(): number[][] } };
        scores.push(...logits.tolist().map((row) => row[0] ?? -Infinity));
      }
      return scores;
    });
  }
}
