import type { FileType } from '@footnote/shared';
import type { Block, ParsedDocument, ParseOptions } from './types';
import { UnprocessableDocumentError } from './types';
import { parsePdf } from './pdf';
import { parseDocx } from './docx';
import { parseCsv, parsePlainText } from './text';
import { chunkBlocks, type Chunk } from './chunker';
import { INJECTION_WARNING, looksLikePromptInjection } from './injection';

export async function parseFile(fileType: FileType, data: Buffer, opts: ParseOptions): Promise<ParsedDocument> {
  let doc: ParsedDocument;
  switch (fileType) {
    case 'pdf':
      doc = await parsePdf(data, opts);
      break;
    case 'docx':
      doc = await parseDocx(data);
      break;
    case 'txt':
    case 'md':
      doc = parsePlainText(data, fileType);
      break;
    case 'csv':
      doc = parseCsv(data);
      break;
  }
  const blocks = doc.blocks.filter(hasContent);
  const chars = blocks.reduce((n, b) => n + (b.kind === 'table' ? b.rows.flat().join('').length : b.text.length), 0);
  if (chars < 20) throw new UnprocessableDocumentError("We couldn't find any readable text in this file.");
  return { ...doc, blocks };
}

function hasContent(b: Block): boolean {
  return b.kind === 'table' ? b.rows.some((r) => r.some((c) => c.trim())) : b.text.trim().length > 0;
}

export interface PreparedDocument {
  chunks: Chunk[];
  pageCount: number | null;
  warnings: string[];
}

/** Parse + chunk + quality checks: everything that happens before embedding. */
export async function prepareDocument(fileType: FileType, data: Buffer, opts: ParseOptions): Promise<PreparedDocument> {
  const parsed = await parseFile(fileType, data, opts);
  const chunks = chunkBlocks(parsed.blocks);
  if (chunks.length === 0) throw new UnprocessableDocumentError("We couldn't find any readable text in this file.");
  const warnings = [...parsed.warnings];
  if (chunks.some((c) => looksLikePromptInjection(c.content))) warnings.push(INJECTION_WARNING);
  return { chunks, pageCount: parsed.pageCount, warnings };
}
