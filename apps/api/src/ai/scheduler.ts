/**
 * Serializes work on one CPU-bound model with two priorities. Chat queries
 * (high) jump ahead of document indexing (low), so a question asked while a
 * 500-page PDF is being embedded waits for at most one batch, not the whole file.
 */
export class PriorityLock {
  private busy = false;
  private high: (() => void)[] = [];
  private low: (() => void)[] = [];

  async run<T>(priority: 'high' | 'low', fn: () => Promise<T>): Promise<T> {
    await this.acquire(priority);
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(priority: 'high' | 'low'): Promise<void> {
    if (!this.busy) {
      this.busy = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => (priority === 'high' ? this.high : this.low).push(resolve));
  }

  private release(): void {
    const next = this.high.shift() ?? this.low.shift();
    if (next) next();
    else this.busy = false;
  }
}
