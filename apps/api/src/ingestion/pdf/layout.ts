import type { Block } from '../types';
import { cleanText } from '../normalize';

/**
 * Layout analysis for PDFs: from positioned text fragments to blocks.
 *
 * PDFs don't store paragraphs, columns or tables, only glyph runs at x/y
 * positions. These pure functions reconstruct structure geometrically:
 *   items -> lines (with cells split at wide gaps)
 *         -> repeated headers/footers removed
 *         -> two-column pages read column by column
 *         -> tables detected from whitespace columns shared by consecutive rows
 *         -> headings / paragraphs / list items
 * Everything here is deterministic and unit-tested with synthetic input.
 */

/** A text fragment in top-left page coordinates (points). `y` is the baseline. */
export interface PItem {
  text: string;
  x: number;
  y: number;
  w: number;
  size: number;
}

export interface PPage {
  number: number;
  width: number;
  height: number;
  items: PItem[];
  /** Text that isn't horizontal (rotated labels, watermarks): kept, appended at the end. */
  offAxisText: string[];
}

/** One text fragment of a cell, as the PDF drew it. */
export interface CellPart {
  x0: number;
  x1: number;
  text: string;
  /** A space separates it from the previous part of the same cell. */
  spaceBefore: boolean;
}

export interface Cell {
  x0: number;
  x1: number;
  text: string;
  /** Horizontal gap to the previous cell on the line (0 for the first). */
  gapBefore: number;
  /** The fragments the cell was built from, left to right. Table detection uses them to split a cell that bridges two columns. */
  parts?: CellPart[];
}

export interface Line {
  page: number;
  y: number;
  x0: number;
  x1: number;
  size: number;
  cells: Cell[];
}

/** Gap (in ems) that separates table cells rather than words. */
const CELL_GAP_EM = 1.2;
/** Gap (in ems) above which adjacent fragments need a space between them. */
const SPACE_GAP_EM = 0.12;

export const lineText = (l: Line) => l.cells.map((c) => c.text).join(' ');

// ---------------------------------------------------------------------------
// Lines and cells
// ---------------------------------------------------------------------------

export function groupLines(items: PItem[], page: number): Line[] {
  const sorted = items.filter((it) => it.text.trim().length > 0 && it.size > 0).sort((a, b) => a.y - b.y || a.x - b.x);

  const groups: { y: number; size: number; items: PItem[] }[] = [];
  for (const it of sorted) {
    let target: (typeof groups)[number] | undefined;
    // Only the most recent few lines can be within tolerance (input is y-sorted).
    for (let i = groups.length - 1; i >= 0 && i >= groups.length - 4; i--) {
      const g = groups[i]!;
      const tol = 0.45 * Math.min(g.size, it.size) + 0.5;
      if (Math.abs(g.y - it.y) <= tol) {
        target = g;
        break;
      }
    }
    if (target) {
      target.items.push(it);
      // Anchor on the largest font: superscripts shouldn't move the baseline.
      if (it.size > target.size) {
        target.size = it.size;
        target.y = it.y;
      }
    } else {
      groups.push({ y: it.y, size: it.size, items: [it] });
    }
  }

  return groups
    .map((g) => {
      const cells = buildCells(g.items);
      return {
        page,
        y: g.y,
        x0: cells[0]?.x0 ?? 0,
        x1: Math.max(...cells.map((c) => c.x1)),
        size: dominantSize(g.items),
        cells,
      };
    })
    .filter((l) => l.cells.length > 0)
    .sort((a, b) => a.y - b.y);
}

function dominantSize(items: PItem[]): number {
  const weight = new Map<number, number>();
  for (const it of items) {
    const key = Math.round(it.size * 2) / 2;
    weight.set(key, (weight.get(key) ?? 0) + it.text.length);
  }
  let best = items[0]?.size ?? 10;
  let bestW = -1;
  for (const [size, w] of weight) {
    if (w > bestW) {
      best = size;
      bestW = w;
    }
  }
  return best;
}

export function buildCells(items: PItem[]): Cell[] {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  const cells: Cell[] = [];
  let cur: Cell | null = null;
  let prev: PItem | null = null;
  for (const it of sorted) {
    // Some PDFs draw text twice, slightly offset, to fake bold. Skip the copy.
    if (prev && prev.text === it.text && Math.abs(prev.x - it.x) < 1.5) continue;
    const part = { x0: it.x, x1: it.x + it.w, text: it.text, spaceBefore: false };
    if (!cur) {
      cur = { x0: it.x, x1: it.x + it.w, text: it.text, gapBefore: 0, parts: [part] };
    } else {
      const gap: number = it.x - cur.x1;
      if (gap > CELL_GAP_EM * it.size) {
        cells.push(finishCell(cur));
        cur = { x0: it.x, x1: it.x + it.w, text: it.text, gapBefore: gap, parts: [part] };
      } else {
        const needsSpace = gap > SPACE_GAP_EM * it.size && !/\s$/.test(cur.text) && !/^\s/.test(it.text);
        cur.text += (needsSpace ? ' ' : '') + it.text;
        cur.x1 = Math.max(cur.x1, it.x + it.w);
        cur.parts!.push({ ...part, spaceBefore: needsSpace });
      }
    }
    prev = it;
  }
  if (cur) cells.push(finishCell(cur));
  return cells.filter((c) => c.text.length > 0);
}

function finishCell(c: Cell): Cell {
  return { ...c, text: cleanText(c.text).trim() };
}

// ---------------------------------------------------------------------------
// Running headers / footers
// ---------------------------------------------------------------------------

const PAGE_NUMBER_RE = /^(page\s*)?[-\u2013\u2014]?\s*\d{1,4}\s*[-\u2013\u2014]?(\s*(of|\/)\s*\d{1,4})?$/i;

/**
 * Remove lines that repeat in the top/bottom margin across pages (running
 * titles, confidentiality notices, page numbers). They pollute every chunk
 * and drown out real matches in search.
 */
export function removeRunningHeadersFooters(pages: { lines: Line[]; height: number }[]): Line[][] {
  const zone = (l: Line, h: number) => l.y < h * 0.09 || l.y > h * 0.91;
  const norm = (l: Line) => lineText(l).toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

  const counts = new Map<string, number>();
  for (const p of pages) {
    const seen = new Set<string>();
    for (const l of p.lines) if (zone(l, p.height)) seen.add(norm(l));
    for (const key of seen) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
  const repeated = new Set([...counts].filter(([, n]) => pages.length >= 3 && n >= threshold).map(([k]) => k));

  return pages.map((p) =>
    p.lines.filter((l) => {
      if (!zone(l, p.height)) return true;
      if (PAGE_NUMBER_RE.test(lineText(l).trim())) return false;
      return !repeated.has(norm(l));
    }),
  );
}

// ---------------------------------------------------------------------------
// Two-column pages
// ---------------------------------------------------------------------------

export interface Gutter {
  x0: number;
  x1: number;
}

/**
 * Find a vertical whitespace gutter that splits the page into two prose
 * columns. Conservative on purpose: a table with a wide gap must NOT be read
 * column-by-column, so both sides have to look like running text.
 */
export function findGutter(items: PItem[]): Gutter | null {
  const textItems = items.filter((it) => it.text.trim().length > 0);
  if (textItems.length < 30) return null;
  const minX = Math.min(...textItems.map((i) => i.x));
  const maxX = Math.max(...textItems.map((i) => i.x + i.w));
  const width = maxX - minX;
  if (width < 250) return null;

  const bins = new Uint32Array(Math.ceil(width) + 2);
  for (const it of textItems) {
    const a = Math.max(0, Math.floor(it.x - minX));
    const b = Math.min(bins.length - 1, Math.ceil(it.x + it.w - minX));
    for (let x = a; x < b; x++) bins[x]!++;
  }
  // A few full-width lines (titles) may cross the gutter.
  const crossingAllowance = Math.max(1, Math.floor(textItems.length * 0.03));
  const lo = Math.floor(width * 0.3);
  const hi = Math.ceil(width * 0.7);
  let best: Gutter | null = null;
  let runStart = -1;
  for (let x = lo; x <= hi + 1; x++) {
    const open = x <= hi && bins[x]! <= crossingAllowance;
    if (open && runStart < 0) runStart = x;
    if (!open && runStart >= 0) {
      const run = { x0: runStart + minX, x1: x - 1 + minX };
      if (run.x1 - run.x0 >= 8 && (!best || run.x1 - run.x0 > best.x1 - best.x0)) best = run;
      runStart = -1;
    }
  }
  if (!best) return null;

  const left = textItems.filter((i) => i.x + i.w <= best.x0 + 1);
  const right = textItems.filter((i) => i.x >= best.x1 - 1);
  const chars = (xs: PItem[]) => xs.reduce((s, i) => s + i.text.length, 0);
  const total = chars(textItems);
  if (chars(left) < total * 0.25 || chars(right) < total * 0.25) return null;

  const proseLike = (side: PItem[]) => {
    const lines = groupLines(side, 0);
    if (lines.length < 6) return false;
    const avg = lines.reduce((s, l) => s + lineText(l).length, 0) / lines.length;
    const multiCell = lines.filter((l) => l.cells.length > 1).length / lines.length;
    return avg >= 28 && multiCell < 0.3;
  };
  if (!proseLike(left) || !proseLike(right)) return null;

  const ys = textItems.map((i) => i.y);
  const span = Math.max(...ys) - Math.min(...ys) || 1;
  const extent = (side: PItem[]) => {
    const sy = side.map((i) => i.y);
    return (Math.max(...sy) - Math.min(...sy)) / span;
  };
  if (extent(left) < 0.35 || extent(right) < 0.35) return null;
  return best;
}

/**
 * Reading order for one page. Single-column pages are read top to bottom.
 * Two-column pages are cut into horizontal bands at full-width lines; within
 * each band the left column is read before the right.
 */
export function orderPageLines(page: PPage): Line[] {
  const gutter = findGutter(page.items);
  if (!gutter) return groupLines(page.items, page.number);

  const crosses = (it: PItem) => it.x < gutter.x1 - 1 && it.x + it.w > gutter.x0 + 1;
  const allLines = groupLines(page.items, page.number);
  const out: Line[] = [];
  let band: PItem[] = [];
  const flush = () => {
    if (band.length === 0) return;
    const mid = (gutter.x0 + gutter.x1) / 2;
    out.push(
      ...groupLines(
        band.filter((i) => i.x + i.w / 2 < mid),
        page.number,
      ),
    );
    out.push(
      ...groupLines(
        band.filter((i) => i.x + i.w / 2 >= mid),
        page.number,
      ),
    );
    band = [];
  };
  // Re-associate items with their line to decide spanning vs columnar.
  const byLine = assignItemsToLines(page.items, allLines);
  allLines.forEach((line, idx) => {
    const items = byLine[idx] ?? [];
    if (items.some(crosses)) {
      flush();
      out.push(line);
    } else {
      band.push(...items);
    }
  });
  flush();
  return out;
}

function assignItemsToLines(items: PItem[], lines: Line[]): PItem[][] {
  const result: PItem[][] = lines.map(() => []);
  for (const it of items) {
    if (!it.text.trim()) continue;
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < lines.length; i++) {
      const d = Math.abs(lines[i]!.y - it.y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best >= 0) result[best]!.push(it);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export type Segment = { kind: 'line'; line: Line } | { kind: 'table'; rows: string[][]; page: number };

/**
 * Detect tables as runs of consecutive multi-cell lines whose cells fall into
 * shared whitespace-separated columns. Column boundaries come from gaps in the
 * combined horizontal coverage of all cells, which handles left-, right- and
 * centre-aligned columns alike. Wrapped cell text (a line with text only in a
 * later column) is merged into the row above.
 */
export function detectTables(lines: Line[]): Segment[] {
  const out: Segment[] = [];
  let i = 0;
  while (i < lines.length) {
    const start = lines[i]!;
    if (start.cells.length < 2) {
      out.push({ kind: 'line', line: start });
      i++;
      continue;
    }
    // Grow a candidate run.
    let j = i + 1;
    while (j < lines.length) {
      const prev = lines[j - 1]!;
      const cur = lines[j]!;
      const gap = cur.y - prev.y;
      const lineHeight = Math.max(prev.size, cur.size) * 1.2;
      if (gap > lineHeight * 2.6) break;
      const isRow = cur.cells.length >= 2;
      const isContinuation = cur.cells.length === 1 && cur.x0 > start.x0 + start.size * 2;
      if (!isRow && !isContinuation) break;
      j++;
    }
    const run = lines.slice(i, j);
    const table = runToTable(run);
    if (table) {
      out.push({ kind: 'table', rows: table, page: start.page });
      i = j;
    } else {
      out.push({ kind: 'line', line: start });
      i++;
    }
  }
  return out;
}

const partsOf = (c: Cell): CellPart[] => c.parts ?? [{ x0: c.x0, x1: c.x1, text: c.text, spaceBefore: false }];

function runToTable(run: Line[]): string[][] | null {
  const rowLines = run.filter((l) => l.cells.length >= 2);
  if (rowLines.length < 2) return null;

  const cells = run.flatMap((l) => l.cells);
  const minX = Math.min(...cells.map((c) => c.x0));
  const maxX = Math.max(...cells.map((c) => c.x1));
  const size = median(run.map((l) => l.size));
  const minGap = Math.max(3, size * 0.4);

  // Column boundaries are gaps in the combined horizontal coverage of all cells.
  // A cell can bridge a gap without covering it: in a wrapped header, two
  // right-aligned titles can sit closer than the cell-split threshold
  // ("Shipments On-time delivery") although every data row shows the gap.
  // So coverage is counted per fragment: `solid` where text is, `bridged`
  // where a cell spans a wide gap between its own fragments. A gap that only
  // a few lines bridge, never with text, is still a boundary.
  const solid = new Uint16Array(Math.ceil(maxX - minX) + 2);
  const bridged = new Uint16Array(solid.length);
  const mark = (bins: Uint16Array, x0: number, x1: number) => {
    const a = Math.max(0, Math.floor(x0 - minX));
    const b = Math.min(bins.length - 1, Math.ceil(x1 - minX));
    for (let x = a; x < b; x++) bins[x]!++;
  };
  for (const c of cells) {
    const parts = partsOf(c);
    parts.forEach((p, i) => {
      mark(solid, p.x0, p.x1);
      const prev = parts[i - 1];
      if (prev && p.x0 > prev.x1) mark(p.x0 - prev.x1 >= minGap ? bridged : solid, prev.x1, p.x0);
    });
  }
  const maxBridged = Math.floor(run.length / 4);
  const separators: number[] = [];
  let runStart = -1;
  for (let x = 0; x < solid.length; x++) {
    if (solid[x] === 0 && bridged[x]! <= maxBridged) {
      if (runStart < 0) runStart = x;
    } else if (runStart >= 0) {
      if (x - runStart >= minGap && runStart > 0) separators.push(minX + (runStart + x) / 2);
      runStart = -1;
    }
  }
  const nCols = separators.length + 1;
  if (nCols < 2 || nCols > 30) return null;

  const colOf = (p: CellPart) => {
    const center = (p.x0 + p.x1) / 2;
    let k = 0;
    while (k < separators.length && center > separators[k]!) k++;
    return k;
  };

  const lineRows = run.map((line) => {
    const row = new Array<string>(nCols).fill('');
    for (const c of line.cells) {
      partsOf(c).forEach((p, i) => {
        const k = colOf(p);
        const space = row[k] && (i === 0 || p.spaceBefore) ? ' ' : '';
        row[k] += space + p.text;
      });
    }
    return row.map((text) => cleanText(text).replace(/\s+/g, ' ').trim());
  });

  // Distance between the first lines of consecutive rows. A line set closer
  // than that, with an empty first column, is wrapped text of the row above
  // (for example a header that wraps onto a second line).
  const rowStartGaps: number[] = [];
  for (let n = 1; n < run.length; n++) if (lineRows[n]![0]) rowStartGaps.push(run[n]!.y - run[n - 1]!.y);
  const pitch = median(rowStartGaps);

  const rows: string[][] = [];
  run.forEach((line, n) => {
    const row = lineRows[n]!;
    const filled = row.filter(Boolean).length;
    const tight = n > 0 && pitch > 0 && line.y - run[n - 1]!.y < pitch * 0.8;
    if (rows.length > 0 && row[0] === '' && (line.cells.length === 1 || tight)) {
      // Wrapped text inside cells: append to the row above.
      const above = rows[rows.length - 1]!;
      row.forEach((text, k) => {
        if (text) above[k] = above[k] ? `${above[k]} ${text}` : text;
      });
    } else if (filled > 0) {
      rows.push(row);
    }
  });
  const wellFormed = rows.filter((r) => r.filter(Boolean).length >= 2).length;
  if (rows.length < 2 || wellFormed / rows.length < 0.6) return null;
  // Long prose "cells" mean this is text with odd spacing, not a table.
  const avgCell = mean(
    rows
      .flat()
      .filter(Boolean)
      .map((c) => c.length),
  );
  if (avgCell > 90) return null;
  return rows;
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

const LIST_RE =
  /^(\s*)([\u2022\u25E6\u25AA\u25AB\u25CF\u25CB\u25A0\u25A1\u2023\u2043\u2219\u00B7\-*\u2013]|\(?\d{1,3}[.)]|\(?[a-z][.)]|\(?[ivx]{1,5}[.)])\s+/i;
const NUMBERED_HEADING_RE =
  /^((section|article|part|chapter|schedule|appendix|annex)\s+[\dA-Z]+[.:]?|\d{1,2}(\.\d{1,2}){0,3}\.?|[A-Z]\.|[IVX]{1,6}\.)\s+\S/i;

export interface BlockStyle {
  bodySize: number;
  /** Distinct heading font sizes, largest first: index + 1 = heading level. */
  headingSizes: number[];
  /** Document vocabulary, used to repair hyphenation correctly. */
  vocab?: Set<string>;
}

export function computeStyle(lines: Line[]): BlockStyle {
  const weight = new Map<number, number>();
  for (const l of lines) {
    const key = Math.round(l.size * 2) / 2;
    weight.set(key, (weight.get(key) ?? 0) + lineText(l).length);
  }
  let bodySize = 10;
  let best = -1;
  for (const [size, w] of weight) {
    if (w > best) {
      best = w;
      bodySize = size;
    }
  }
  // Headings are a little larger than body text (Word's Heading 3 is 12pt
  // over 11pt body) and set little text. A larger size carrying a lot of text
  // is a second body size, such as an introduction, not a heading style.
  const headingSizes = [...weight.keys()]
    .filter((s) => s >= bodySize * 1.08 && weight.get(s)! <= best * 0.4)
    .sort((a, b) => b - a)
    .slice(0, 5);
  return { bodySize, headingSizes };
}

function headingLevel(line: Line, style: BlockStyle): number | null {
  const text = lineText(line).trim();
  if (text.length < 2 || text.length > 140 || !/[A-Za-z\u00C0-\uFFFF]/.test(text)) return null;
  if (/[.;,]$/.test(text) && !/^\d+(\.\d+)*\.$/.test(text)) return null;
  const size = Math.round(line.size * 2) / 2;
  const idx = style.headingSizes.indexOf(size);
  if (idx >= 0) return idx + 1;
  const level = style.headingSizes.length + 1;
  const letters = text.replace(/[^A-Za-z]/g, '');
  const isCaps = letters.length >= 4 && letters === letters.toUpperCase();
  if (size >= style.bodySize * 0.95 && text.length <= 80) {
    if (NUMBERED_HEADING_RE.test(text) && !LIST_RE.test(text.replace(NUMBERED_HEADING_RE, ''))) {
      const words = text.split(/\s+/).slice(1);
      const capitalized = words.filter((w) => /^[A-Z0-9(]/.test(w)).length;
      if (words.length > 0 && capitalized / words.length >= 0.6) return level;
    }
    if (isCaps && text.length <= 70 && !/\d{3,}/.test(text)) return level;
  }
  return null;
}

/**
 * Lines set in a heading size that are really a paragraph in larger type,
 * such as an introduction: a run of closely spaced lines of that size that
 * ends like a sentence, or is longer than any heading would be.
 */
function largeTypeParagraphLines(segments: Segment[], style: BlockStyle): Set<Line> {
  const out = new Set<Line>();
  const sizeKey = (l: Line) => Math.round(l.size * 2) / 2;
  let run: Line[] = [];
  const flush = () => {
    const last = run[run.length - 1];
    if (last && run.length >= 2 && (/[.;,]$/.test(lineText(last).trim()) || run.length > 4)) {
      for (const l of run) out.add(l);
    }
    run = [];
  };
  for (const seg of segments) {
    if (seg.kind !== 'line' || !style.headingSizes.includes(sizeKey(seg.line))) {
      flush();
      continue;
    }
    const prev = run[run.length - 1];
    const gap = prev ? seg.line.y - prev.y : 0;
    if (prev && (sizeKey(prev) !== sizeKey(seg.line) || gap <= 0 || gap > seg.line.size * 1.6)) flush();
    run.push(seg.line);
  }
  flush();
  return out;
}

/** Turn ordered segments (lines and tables) of one page into blocks. */
export function segmentsToBlocks(segments: Segment[], style: BlockStyle): Block[] {
  const blocks: Block[] = [];
  const prose = largeTypeParagraphLines(segments, style);
  let para: { lines: Line[]; kind: 'paragraph' | 'list-item' } | null = null;

  const flushPara = () => {
    if (!para) return;
    const text = joinLines(
      para.lines.map((l) => renderLine(l)),
      style.vocab,
    );
    if (text) blocks.push({ kind: para.kind, text, page: para.lines[0]!.page });
    para = null;
  };

  let prevLine: Line | null = null;
  for (const seg of segments) {
    if (seg.kind === 'table') {
      flushPara();
      blocks.push({
        kind: 'table',
        rows: seg.rows,
        page: seg.page,
        pageEnd: seg.page,
        rowPages: seg.rows.map(() => seg.page),
      });
      prevLine = null;
      continue;
    }
    const line = seg.line;
    const level = prose.has(line) ? null : headingLevel(line, style);
    if (level !== null) {
      flushPara();
      const text = lineText(line).trim();
      const last = blocks[blocks.length - 1];
      // Merge multi-line headings of the same style.
      if (last?.kind === 'heading' && last.level === level && prevLine && line.y - prevLine.y < line.size * 1.8) {
        last.text = `${last.text} ${text}`;
      } else {
        blocks.push({ kind: 'heading', text, level, page: line.page });
      }
      prevLine = line;
      continue;
    }

    const isListStart = LIST_RE.test(lineText(line));
    if (para && prevLine) {
      const gap = line.y - prevLine.y;
      const lineHeight = Math.max(line.size, prevLine.size) * 1.25;
      const sizeChange = Math.abs(line.size - prevLine.size) > prevLine.size * 0.15;
      const prevText = lineText(prevLine);
      const indented = line.x0 > prevLine.x0 + line.size * 1.2 && /[.:!?]$/.test(prevText);
      if (gap > lineHeight * 1.45 || sizeChange || isListStart || indented || gap < 0) flushPara();
    }
    if (!para) para = { lines: [], kind: isListStart ? 'list-item' : 'paragraph' };
    para.lines.push(line);
    prevLine = line;
  }
  flushPara();
  return blocks;
}

function renderLine(line: Line): string {
  return line.cells
    .map((c, i) => (i === 0 ? c.text : `${c.gapBefore > line.size * 3 ? ' | ' : ' '}${c.text}`))
    .join('');
}

/** Left halves that almost always form real hyphenated compounds ("forty-five", "non-disclosure"). */
const COMPOUND_PREFIXES = new Set(
  (
    'self non co well cross multi semi anti ex quasi third long short full part year half mid high low ' +
    'one two three four five six seven eight nine ten twenty thirty forty fifty sixty seventy eighty ninety'
  ).split(' '),
);

/** Lower-cased words (hyphenated forms included) seen anywhere in the document. */
export function buildVocabulary(lines: Line[]): Set<string> {
  const vocab = new Set<string>();
  for (const l of lines) {
    for (const w of lineText(l)
      .toLowerCase()
      .match(/[a-z]+(?:-[a-z]+)*/g) ?? [])
      vocab.add(w);
  }
  return vocab;
}

/**
 * Join wrapped lines, repairing words hyphenated across a line break.
 * A line-final hyphen is ambiguous: "insur-|ance" should become "insurance",
 * but "forty-|five" must stay "forty-five". Use document evidence when we
 * have it (the hyphenated form appears elsewhere) and known compound prefixes.
 */
export function joinLines(lines: string[], vocab?: Set<string>): string {
  let out = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!out) {
      out = line;
    } else if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(line)) {
      const left = /([A-Za-z]+)-$/.exec(out)?.[1]?.toLowerCase() ?? '';
      const right = /^([a-z]+)/.exec(line)?.[1] ?? '';
      const joined = left + right;
      const hyphenated = `${left}-${right}`;
      const keepHyphen = !vocab?.has(joined) && (COMPOUND_PREFIXES.has(left) || vocab?.has(hyphenated) === true);
      out = keepHyphen ? out + line : out.slice(0, -1) + line;
    } else {
      out += ` ${line}`;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Merge a table that continues across a page break into one block, dropping
 * the repeated header row if the next page repeats it.
 */
export function mergeContinuedTables(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (
      b.kind === 'table' &&
      last?.kind === 'table' &&
      b.page !== null &&
      (last.pageEnd ?? last.page) !== null &&
      b.page === (last.pageEnd ?? last.page)! + 1 &&
      b.rows[0]?.length === last.rows[0]?.length
    ) {
      const sameHeader = b.rows[0]!.join('|').toLowerCase() === last.rows[0]!.join('|').toLowerCase();
      const added = sameHeader ? b.rows.slice(1) : b.rows;
      last.rowPages ??= last.rows.map(() => last.page);
      last.rows.push(...added);
      last.rowPages.push(...added.map(() => b.page));
      last.pageEnd = b.page;
      continue;
    }
    out.push(b);
  }
  return out;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}
