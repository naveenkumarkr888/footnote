import { createHash } from 'node:crypto';
import type { Embedder } from './types';

/**
 * Deterministic embedder for tests and CI: hashes word stems into buckets.
 * Texts that share words get similar vectors, which is enough to exercise
 * retrieval end to end without downloading model weights.
 */
export class FakeEmbedder implements Embedder {
  readonly model = 'fake-hashing-embedder';

  constructor(readonly dimensions = 384) {}

  async warmup(): Promise<void> {}

  async embedDocuments(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.embed(t));
  }

  async embedQuery(text: string): Promise<number[]> {
    return this.embed(text);
  }

  private embed(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    for (const word of words) {
      if (word.length < 3) continue;
      const stem = word.slice(0, 6);
      const h = createHash('md5').update(stem).digest();
      v[h.readUInt16BE(0) % this.dimensions]! += 1;
      v[h.readUInt16BE(2) % this.dimensions]! += 0.5;
    }
    const norm = Math.hypot(...v) || 1;
    return v.map((x) => x / norm);
  }
}
