import type { FileType } from '@footnote/shared';

/**
 * Parsers turn any supported file into the same structure: an ordered list
 * of blocks in reading order. The chunker only ever sees blocks, so adding a
 * format means writing one parser.
 */
export type Block =
  | { kind: 'heading'; text: string; level: number; page: number | null }
  | { kind: 'paragraph'; text: string; page: number | null }
  | { kind: 'list-item'; text: string; page: number | null }
  /**
   * rows[0] is treated as the header row. rowPages (aligned with rows) keeps
   * per-row page numbers for tables that span pages, so citations stay precise.
   */
  | {
      kind: 'table';
      rows: string[][];
      page: number | null;
      pageEnd?: number | null;
      rowPages?: (number | null)[];
    };

export interface ParsedDocument {
  fileType: FileType;
  blocks: Block[];
  /** Null for formats without pages (DOCX, text, CSV). */
  pageCount: number | null;
  /** Things the user should know about extraction quality. */
  warnings: string[];
}

export interface ParseOptions {
  maxPdfPages: number;
  /** 0..1 progress for long documents. */
  onProgress?: (fraction: number) => void | Promise<void>;
}

/** A parsing failure the user can act on (wrong file, password, scanned, too long...). */
export class UnprocessableDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnprocessableDocumentError';
  }
}
