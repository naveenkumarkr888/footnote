import Papa from 'papaparse';
import type { Block, ParsedDocument } from './types';
import { UnprocessableDocumentError } from './types';
import { cleanText, squash } from './normalize';

/** Decode text files: UTF-8 (with/without BOM), UTF-16 by BOM, else Windows-1252. */
export function decodeText(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

const MD_HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const LIST_ITEM = /^\s*([-*+\u2022]|\d{1,3}[.)])\s+(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

export function parsePlainText(buffer: Buffer, flavor: 'txt' | 'md'): ParsedDocument {
  const lines = cleanText(decodeText(buffer)).split(/\r?\n/);
  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[][] | null = null;
  let inFence = false;
  let fence: string[] = [];

  const flushPara = () => {
    const text = squash(para.join(' '));
    if (text) blocks.push({ kind: 'paragraph', text, page: null });
    para = [];
  };
  const flushTable = () => {
    if (table && table.length > 0) blocks.push({ kind: 'table', rows: table, page: null });
    table = null;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (flavor === 'md' && /^\s*(```|~~~)/.test(line)) {
      if (inFence) {
        blocks.push({ kind: 'paragraph', text: fence.join('\n'), page: null });
        fence = [];
      } else {
        flushPara();
        flushTable();
      }
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      fence.push(line);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushTable();
      continue;
    }
    if (flavor === 'md') {
      const h = MD_HEADING.exec(line);
      if (h) {
        flushPara();
        flushTable();
        blocks.push({ kind: 'heading', text: squash(h[2]!), level: h[1]!.length, page: null });
        continue;
      }
      if (TABLE_ROW.test(line)) {
        flushPara();
        if (TABLE_SEPARATOR.test(line)) continue;
        const cells = line
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split(/(?<!\\)\|/);
        (table ??= []).push(cells.map((c) => squash(c.replace(/\\\|/g, '|'))));
        continue;
      }
    }
    flushTable();
    const li = LIST_ITEM.exec(line);
    if (li) {
      flushPara();
      blocks.push({ kind: 'list-item', text: `- ${squash(li[2]!)}`, page: null });
      continue;
    }
    para.push(line.trim());
  }
  if (inFence && fence.length) blocks.push({ kind: 'paragraph', text: fence.join('\n'), page: null });
  flushPara();
  flushTable();
  return { fileType: flavor, blocks, pageCount: null, warnings: [] };
}

const MAX_CSV_ROWS = 20_000;

export function parseCsv(buffer: Buffer): ParsedDocument {
  const parsed = Papa.parse<string[]>(decodeText(buffer).replace(/^\uFEFF/, ''), {
    skipEmptyLines: 'greedy',
  });
  let rows = parsed.data
    .filter((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim()))
    .map((r) => r.map((c) => squash(String(c ?? ''))));
  if (rows.length === 0) throw new UnprocessableDocumentError('This CSV file is empty.');

  const warnings: string[] = [];
  if (rows.length > MAX_CSV_ROWS + 1) {
    warnings.push(
      `Only the first ${MAX_CSV_ROWS.toLocaleString('en-US')} of ${(rows.length - 1).toLocaleString('en-US')} rows were indexed.`,
    );
    rows = rows.slice(0, MAX_CSV_ROWS + 1);
  }
  const header = rows[0]!;
  const summary = `Spreadsheet with ${rows.length - 1} data row${rows.length === 2 ? '' : 's'} and ${header.length} column${header.length === 1 ? '' : 's'}: ${header.filter(Boolean).join(', ')}.`;
  return {
    fileType: 'csv',
    blocks: [
      { kind: 'paragraph', text: summary, page: null },
      { kind: 'table', rows, page: null },
    ],
    pageCount: null,
    warnings,
  };
}
