import type { Block } from './types';
import { estimateTokens, renderTable, squash } from './normalize';

export interface Chunk {
  index: number;
  /** Markdown-ish text shown to the model and in the source viewer. */
  content: string;
  /** e.g. "Employee Handbook > Leave > Carry-over" (section context for retrieval and citations). */
  headingPath: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  tokenCount: number;
}

export interface ChunkOptions {
  targetTokens: number;
  maxTokens: number;
  overlapTokens: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { targetTokens: 300, maxTokens: 420, overlapTokens: 45 };

type PieceKind = 'heading' | 'prose' | 'list' | 'table';
interface Piece {
  kind: PieceKind;
  text: string;
  tokens: number;
  pageStart: number | null;
  pageEnd: number | null;
  path: string | null;
  overlap?: boolean;
}

const SENTENCE_SPLIT = /(?<=[.!?:;])\s+(?=["'([]?[A-Z0-9\u00C0-\u024F])/;

/**
 * Structure-aware chunking:
 * - chunks start at headings where possible and carry their heading path;
 * - paragraphs are never split mid-sentence; prose chunks overlap by ~1-2 sentences;
 * - tables are never split mid-row; a long table is split into parts that each
 *   repeat the header row, so a retrieved row is still interpretable.
 */
export function chunkBlocks(blocks: Block[], opts: ChunkOptions = DEFAULT_CHUNK_OPTIONS): Chunk[] {
  const chunks: Chunk[] = [];
  const headings: { level: number; text: string }[] = [];
  let buf: Piece[] = [];
  let bufTokens = 0;

  const currentPath = () =>
    headings
      .map((h) => h.text.slice(0, 80))
      .join(PATH_SEPARATOR)
      .slice(0, 240) || null;

  const push = (p: Omit<Piece, 'path'>) => {
    buf.push({ ...p, path: currentPath() });
    bufTokens += p.tokens;
  };

  const flush = (withOverlap: boolean) => {
    const real = buf.filter((p) => !p.overlap);
    if (real.length === 0 || real.every((p) => p.kind === 'heading')) {
      // Nothing but headings (or carried-over overlap): keep them for the next chunk.
      buf = buf.filter((p) => !p.overlap);
      bufTokens = buf.reduce((s, p) => s + p.tokens, 0);
      return;
    }
    const content = render(buf);
    if (content.replace(/[\W_]+/g, '').length >= 8) {
      const pages = buf.flatMap((p) => [p.pageStart, p.pageEnd]).filter((n): n is number => n !== null);
      // Label the chunk with the section its content belongs to. When short sections share
      // a chunk, use their common parent, so a citation never names the wrong section.
      const body = real.filter((p) => p.kind !== 'heading');
      chunks.push({
        index: chunks.length,
        content,
        headingPath: commonPath((body.length > 0 ? body : real).map((p) => p.path)),
        pageStart: pages.length ? Math.min(...pages) : null,
        pageEnd: pages.length ? Math.max(...pages) : null,
        tokenCount: estimateTokens(content),
      });
    }
    const last = buf[buf.length - 1];
    buf = [];
    bufTokens = 0;
    if (withOverlap && last && last.kind === 'prose' && opts.overlapTokens > 0) {
      const tail = tailSentences(last.text, opts.overlapTokens);
      if (tail && tail !== last.text) {
        push({
          kind: 'prose',
          text: tail,
          tokens: estimateTokens(tail),
          pageStart: last.pageEnd,
          pageEnd: last.pageEnd,
          overlap: true,
        });
      }
    }
  };

  const addProse = (kind: 'prose' | 'list', text: string, page: number | null) => {
    const tokens = estimateTokens(text);
    if (tokens > opts.maxTokens) {
      for (const part of splitLong(text, opts.targetTokens, opts.maxTokens)) addProse(kind, part, page);
      return;
    }
    if (bufTokens >= opts.targetTokens || bufTokens + tokens > opts.maxTokens) flush(true);
    push({ kind, text, tokens, pageStart: page, pageEnd: page });
  };

  const addTable = (block: Extract<Block, { kind: 'table' }>) => {
    const rows = block.rows.filter((r) => r.some((c) => c.trim()));
    if (rows.length === 0) return;
    const rowPage = (i: number) => block.rowPages?.[i] ?? block.page;
    const md = renderTable(rows);
    const tokens = estimateTokens(md);
    if (tokens <= opts.maxTokens) {
      if (bufTokens + tokens > opts.maxTokens) flush(false);
      push({ kind: 'table', text: md, tokens, pageStart: block.page, pageEnd: block.pageEnd ?? block.page });
      return;
    }
    flush(false);
    const header = rows[0]!;
    const headerTokens = estimateTokens(renderTable([header]));
    let group: { row: string[]; page: number | null }[] = [];
    let groupTokens = headerTokens;
    let part = 0;
    const emit = () => {
      if (group.length === 0) return;
      const text = (part > 0 ? '_(table continued)_\n\n' : '') + renderTable([header, ...group.map((g) => g.row)]);
      const pages = group.map((g) => g.page).filter((n): n is number => n !== null);
      push({
        kind: 'table',
        text,
        tokens: estimateTokens(text),
        pageStart: pages.length ? Math.min(...pages) : block.page,
        pageEnd: pages.length ? Math.max(...pages) : block.page,
      });
      flush(false);
      part++;
      group = [];
      groupTokens = headerTokens;
    };
    rows.slice(1).forEach((row, i) => {
      const rowTokens = estimateTokens(renderTable([row])) / 2; // header line + separator are counted once
      if (headerTokens + rowTokens > opts.maxTokens) {
        // A single enormous row: index it as "Header: value" prose instead.
        emit();
        const prose = header.map((h, k) => `${squash(h) || `Column ${k + 1}`}: ${squash(row[k] ?? '')}`).join('; ');
        addProse('prose', prose, rowPage(i + 1));
        flush(false);
        return;
      }
      if (group.length > 0 && groupTokens + rowTokens > opts.targetTokens) emit();
      group.push({ row, page: rowPage(i + 1) });
      groupTokens += rowTokens;
    });
    emit();
  };

  for (const block of blocks) {
    switch (block.kind) {
      case 'heading': {
        // Start a new chunk at each heading unless the current one is still tiny.
        if (bufTokens >= opts.targetTokens * 0.25) flush(false);
        if (buf.every((p) => p.overlap)) {
          buf = [];
          bufTokens = 0;
        }
        while (headings.length > 0 && headings[headings.length - 1]!.level >= block.level) headings.pop();
        headings.push({ level: block.level, text: squash(block.text) });
        const text = `${'#'.repeat(Math.min(block.level + 1, 4))} ${squash(block.text)}`;
        push({ kind: 'heading', text, tokens: estimateTokens(text), pageStart: block.page, pageEnd: block.page });
        break;
      }
      case 'paragraph':
        addProse('prose', block.text, block.page);
        break;
      case 'list-item':
        addProse('list', block.text, block.page);
        break;
      case 'table':
        addTable(block);
        break;
    }
  }
  flush(false);
  return chunks;
}

const PATH_SEPARATOR = ' > ';

/** Deepest heading path shared by all pieces, or null when they share none. */
export function commonPath(paths: (string | null)[]): string | null {
  if (paths.length === 0) return null;
  const split = paths.map((p) => (p ? p.split(PATH_SEPARATOR) : []));
  const first = split[0]!;
  let depth = first.length;
  for (const segments of split.slice(1)) {
    let i = 0;
    while (i < depth && i < segments.length && segments[i] === first[i]) i++;
    depth = i;
  }
  return depth > 0 ? first.slice(0, depth).join(PATH_SEPARATOR) : null;
}

function render(pieces: Piece[]): string {
  let out = '';
  pieces.forEach((p, i) => {
    if (i > 0) out += p.kind === 'list' && pieces[i - 1]!.kind === 'list' ? '\n' : '\n\n';
    out += p.text;
  });
  return out.trim();
}

function tailSentences(text: string, maxTokens: number): string {
  const sentences = text.split(SENTENCE_SPLIT);
  let tail = '';
  for (let i = sentences.length - 1; i >= 0; i--) {
    const candidate = sentences[i] + (tail ? ` ${tail}` : '');
    if (estimateTokens(candidate) > maxTokens) break;
    tail = candidate;
  }
  return tail.trim();
}

/** Split an over-long paragraph at sentence boundaries (or words, for run-on text). */
export function splitLong(text: string, targetTokens: number, maxTokens: number): string[] {
  const parts: string[] = [];
  let current = '';
  const pushWords = (sentence: string) => {
    const words = sentence.split(/\s+/);
    let piece = '';
    for (const w of words) {
      if (estimateTokens(`${piece} ${w}`) > targetTokens && piece) {
        parts.push(piece.trim());
        piece = '';
      }
      piece += ` ${w}`;
    }
    if (piece.trim()) current = piece.trim();
  };
  for (const sentence of text.split(SENTENCE_SPLIT)) {
    if (estimateTokens(sentence) > maxTokens) {
      if (current) parts.push(current);
      current = '';
      pushWords(sentence);
      continue;
    }
    if (current && estimateTokens(`${current} ${sentence}`) > targetTokens) {
      parts.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}
