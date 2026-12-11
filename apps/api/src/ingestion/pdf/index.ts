import type { Block, ParsedDocument, ParseOptions } from '../types';
import { UnprocessableDocumentError } from '../types';
import { squash } from '../normalize';
import { extractPdfPages } from './extract';
import {
  buildVocabulary,
  computeStyle,
  detectTables,
  mergeContinuedTables,
  orderPageLines,
  removeRunningHeadersFooters,
  segmentsToBlocks,
} from './layout';

/** Pages with less text than this are treated as image-only (scanned). */
const MIN_PAGE_CHARS = 20;

export async function parsePdf(data: Buffer, opts: ParseOptions): Promise<ParsedDocument> {
  const pages = await extractPdfPages(data, { maxPages: opts.maxPdfPages, onProgress: opts.onProgress });
  const warnings: string[] = [];

  const charCounts = pages.map((p) => p.items.reduce((s, i) => s + i.text.trim().length, 0));
  const emptyPages = pages.filter((_, i) => charCounts[i]! < MIN_PAGE_CHARS).map((p) => p.number);
  if (emptyPages.length === pages.length) {
    throw new UnprocessableDocumentError(
      "No text could be extracted from this PDF. It looks like a scanned image, and scanned PDFs aren't supported yet. Upload a text-based PDF or a Word file instead.",
    );
  }
  if (emptyPages.length > 0) {
    const list =
      emptyPages.length <= 8
        ? `Page${emptyPages.length > 1 ? 's' : ''} ${emptyPages.join(', ')}`
        : `${emptyPages.length} of ${pages.length} pages`;
    warnings.push(
      `${list} contain${emptyPages.length === 1 ? 's' : ''} no extractable text (probably scanned images or figures). Answers can't use ${emptyPages.length === 1 ? 'that page' : 'those pages'}.`,
    );
  }

  const ordered = pages.map((p) => ({ lines: orderPageLines(p), height: p.height }));
  const cleaned = removeRunningHeadersFooters(ordered);
  const style = { ...computeStyle(cleaned.flat()), vocab: buildVocabulary(cleaned.flat()) };

  // Off-axis text that repeats on many pages is a watermark: drop it.
  const offAxisCounts = new Map<string, number>();
  for (const p of pages) {
    for (const s of new Set(p.offAxisText.map((t) => squash(t)))) {
      offAxisCounts.set(s, (offAxisCounts.get(s) ?? 0) + 1);
    }
  }
  const isWatermark = (s: string) =>
    pages.length >= 3 && (offAxisCounts.get(s) ?? 0) >= Math.max(3, pages.length * 0.5);

  const blocks: Block[] = [];
  cleaned.forEach((lines, idx) => {
    blocks.push(...segmentsToBlocks(detectTables(lines), style));
    const page = pages[idx]!;
    const offAxis = page.offAxisText
      .map((t) => squash(t))
      .filter((t) => t && !isWatermark(t))
      .join(' ');
    if (offAxis.length >= 20) blocks.push({ kind: 'paragraph', text: offAxis, page: page.number });
  });

  return {
    fileType: 'pdf',
    blocks: mergeContinuedTables(blocks),
    pageCount: pages.length,
    warnings,
  };
}
