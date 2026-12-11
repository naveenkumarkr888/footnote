import { describe, expect, it } from 'vitest';
import { chunkBlocks, splitLong } from '../../src/ingestion/chunker';
import { estimateTokens } from '../../src/ingestion/normalize';
import type { Block } from '../../src/ingestion/types';
import { paragraphText } from '../helpers/fixtures';

const opts = { targetTokens: 120, maxTokens: 160, overlapTokens: 30 };

describe('chunkBlocks', () => {
  it('keeps chunks within the token budget and overlaps prose by a sentence', () => {
    const blocks: Block[] = Array.from({ length: 6 }, (_, i) => ({
      kind: 'paragraph' as const,
      text: paragraphText(i, 3),
      page: i + 1,
    }));
    const chunks = chunkBlocks(blocks, opts);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(c.tokenCount).toBeLessThanOrEqual(opts.maxTokens + opts.overlapTokens);
    // Overlap: the next chunk starts with the previous chunk's last sentence.
    const lastSentence = chunks[0]!.content.split(/(?<=\.)\s/).pop()!;
    expect(chunks[1]!.content.startsWith(lastSentence)).toBe(true);
    expect(chunks.map((c) => c.index)).toEqual(chunks.map((_, i) => i));
  });

  it('records heading paths and page ranges', () => {
    const blocks: Block[] = [
      { kind: 'heading', text: 'Employee Handbook', level: 1, page: 1 },
      { kind: 'heading', text: 'Leave', level: 2, page: 2 },
      { kind: 'paragraph', text: `Employees receive 25 days of paid leave per year. ${paragraphText(2, 2)}`, page: 2 },
      { kind: 'heading', text: 'Expenses', level: 2, page: 3 },
      { kind: 'paragraph', text: paragraphText(0, 4), page: 3 },
      { kind: 'paragraph', text: paragraphText(1, 4), page: 4 },
    ];
    const chunks = chunkBlocks(blocks, opts);
    expect(chunks[0]!.headingPath).toBe('Employee Handbook > Leave');
    expect(chunks[0]!.content).toContain('## Employee Handbook');
    const expenses = chunks.filter((c) => c.headingPath === 'Employee Handbook > Expenses');
    expect(expenses.length).toBeGreaterThan(0);
    expect(expenses[expenses.length - 1]!.pageEnd).toBe(4);
  });

  it('labels a chunk that spans several short sections with their common parent', () => {
    const chunks = chunkBlocks(
      [
        { kind: 'heading', text: 'Benefits', level: 1, page: 1 },
        { kind: 'heading', text: 'Leave', level: 2, page: 1 },
        { kind: 'paragraph', text: 'Employees receive 25 days of leave.', page: 1 },
        { kind: 'heading', text: 'Overtime', level: 2, page: 1 },
        { kind: 'paragraph', text: 'Overtime needs approval from a manager.', page: 1 },
      ],
      opts,
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.headingPath).toBe('Benefits');
    expect(chunks[0]!.content).toContain('### Overtime');
  });

  it('splits long tables by rows and repeats the header row in every part', () => {
    const header = ['Region', 'Product', 'Units', 'Revenue'];
    const rows = Array.from({ length: 60 }, (_, i) => [`Region ${i}`, `Product ${i}`, String(i * 10), `$${i * 1000}`]);
    const blocks: Block[] = [
      {
        kind: 'table',
        rows: [header, ...rows],
        page: 5,
        pageEnd: 7,
        rowPages: [5, ...rows.map((_, i) => (i < 20 ? 5 : i < 40 ? 6 : 7))],
      },
    ];
    const chunks = chunkBlocks(blocks, opts);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.content).toContain('| Region | Product | Units | Revenue |');
      expect(estimateTokens(c.content)).toBeLessThanOrEqual(opts.maxTokens);
    }
    // Every data row appears exactly once and is never split.
    const all = chunks.map((c) => c.content).join('\n');
    for (const r of rows) expect(all.split(`| ${r.join(' | ')} |`).length - 1).toBe(1);
    // Page ranges follow the rows actually in each part.
    expect(chunks[0]!.pageStart).toBe(5);
    expect(chunks[chunks.length - 1]!.pageEnd).toBe(7);
    expect(chunks[chunks.length - 1]!.pageStart).toBeGreaterThanOrEqual(6);
    expect(chunks[1]!.content).toContain('(table continued)');
  });

  it('keeps consecutive list items together on separate lines', () => {
    const chunks = chunkBlocks(
      [
        { kind: 'paragraph', text: 'Required documents:', page: 1 },
        { kind: 'list-item', text: '- Passport', page: 1 },
        { kind: 'list-item', text: '- Proof of address', page: 1 },
      ],
      opts,
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.content).toBe('Required documents:\n\n- Passport\n- Proof of address');
  });

  it('never emits a chunk that is only a heading', () => {
    const chunks = chunkBlocks(
      [
        { kind: 'heading', text: 'Appendix A', level: 1, page: 9 },
        { kind: 'paragraph', text: 'Definitions used throughout this agreement.', page: 9 },
      ],
      opts,
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.content).toContain('Definitions used');
  });
});

describe('splitLong', () => {
  it('splits at sentence boundaries and falls back to words for run-on text', () => {
    const parts = splitLong(paragraphText(0, 12), 60, 80);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(estimateTokens(p)).toBeLessThanOrEqual(80);
    const runOn = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
    const pieces = splitLong(runOn, 60, 80);
    expect(pieces.join(' ')).toBe(runOn);
    for (const p of pieces) expect(estimateTokens(p)).toBeLessThanOrEqual(80);
  });
});
