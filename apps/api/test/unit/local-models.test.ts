import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalEmbedder, LocalReranker } from '../../src/ai/local-models';

/**
 * The models share the API's machine, which has 1 GB of memory in production.
 * Batches of 16 chunks with ONNX Runtime's default memory arena (which keeps
 * the biggest batch's memory for good) got the API killed mid-answer there.
 * Batches of 4 with the arena off peaked at about 430 MB on the same workload.
 */
const MAX_BATCH = 4;

const seen = vi.hoisted(() => ({
  embedOptions: [] as unknown[],
  rerankOptions: [] as unknown[],
  embedBatches: [] as string[][],
  rerankBatches: [] as string[][],
}));

// Stand-ins that record what each model is asked to run. The "vector" and the
// score of a text are its length, so tests can check results stay in order.
vi.mock('@huggingface/transformers', () => ({
  env: {},
  pipeline: (_task: string, _model: string, options: unknown) => {
    seen.embedOptions.push(options);
    return Promise.resolve((texts: string[]) => {
      seen.embedBatches.push(texts);
      return Promise.resolve({ tolist: () => texts.map((t) => [t.length, 0, 0]) });
    });
  },
  AutoTokenizer: {
    // "Encoding" returns the passages, so the model stand-in can score them.
    from_pretrained: () => Promise.resolve((_queries: string[], { text_pair }: { text_pair: string[] }) => text_pair),
  },
  AutoModelForSequenceClassification: {
    from_pretrained: (_model: string, options: unknown) => {
      seen.rerankOptions.push(options);
      return Promise.resolve((passages: string[]) => {
        seen.rerankBatches.push(passages);
        return Promise.resolve({ logits: { tolist: () => passages.map((p) => [p.length]) } });
      });
    },
  },
}));

const texts = (n: number) => Array.from({ length: n }, (_, i) => `passage ${'x'.repeat(i)}`);
const largest = (batches: string[][]) => Math.max(...batches.map((b) => b.length));

beforeEach(() => {
  for (const list of Object.values(seen)) list.length = 0;
});

describe('local models', () => {
  it('indexes a long document a few chunks at a time, keeping vectors in order', async () => {
    const chunks = texts(40);
    const vectors = await new LocalEmbedder('Xenova/bge-small-en-v1.5', 3).embedDocuments(chunks);
    expect(vectors.map((v) => v[0])).toEqual(chunks.map((c) => c.length));
    expect(largest(seen.embedBatches)).toBeLessThanOrEqual(MAX_BATCH);
  });

  it('reranks the candidate pool a few passages at a time, keeping scores in order', async () => {
    const pool = texts(24);
    const scores = await new LocalReranker('Xenova/ms-marco-MiniLM-L-6-v2').score('hotel cap?', pool);
    expect(scores).toEqual(pool.map((p) => p.length));
    expect(largest(seen.rerankBatches)).toBeLessThanOrEqual(MAX_BATCH);
  });

  it("turns off ONNX Runtime's memory arena for both models", async () => {
    await new LocalEmbedder('Xenova/bge-small-en-v1.5', 3).embedQuery('hotel cap?');
    await new LocalReranker('Xenova/ms-marco-MiniLM-L-6-v2').score('hotel cap?', ['a passage']);
    expect(seen.embedOptions).toHaveLength(1);
    expect(seen.rerankOptions).toHaveLength(1);
    for (const options of [...seen.embedOptions, ...seen.rerankOptions]) {
      expect(options).toMatchObject({ dtype: 'q8', session_options: { enableCpuMemArena: false } });
    }
  });
});
