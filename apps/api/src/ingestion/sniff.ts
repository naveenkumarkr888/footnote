import { fileTypeFromName, type FileType } from '@footnote/shared';

export const MIME_TYPES: Record<FileType, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
};

export function fileTypeFromMime(mimeType: string): FileType | null {
  const entry = Object.entries(MIME_TYPES).find(([, mime]) => mime === mimeType);
  return entry ? (entry[0] as FileType) : null;
}

export type SniffResult = { ok: true; fileType: FileType; mimeType: string } | { ok: false; message: string };

/**
 * Decide the file type from the extension, then confirm it from the bytes.
 * Never trust the browser-supplied MIME type: it's whatever the client says.
 */
export function sniffFile(filename: string, data: Buffer): SniffResult {
  const fromName = fileTypeFromName(filename);
  if (data.length === 0) return { ok: false, message: 'That file is empty.' };
  const head = data.subarray(0, Math.min(data.length, 8192));

  if (head.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) {
    return {
      ok: false,
      message: 'This is an old Office file (.doc/.xls). Save it as .docx (or PDF) and upload that instead.',
    };
  }
  if (!fromName) {
    return { ok: false, message: 'Unsupported file type. Upload a PDF, Word (.docx), text, Markdown or CSV file.' };
  }

  const ok = (fileType: FileType): SniffResult => ({ ok: true, fileType, mimeType: MIME_TYPES[fileType] });

  switch (fromName) {
    case 'pdf':
      return head.subarray(0, 1024).includes('%PDF-')
        ? ok('pdf')
        : { ok: false, message: "This file has a .pdf name but isn't a PDF." };
    case 'docx': {
      const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
      return isZip && data.includes('word/')
        ? ok('docx')
        : { ok: false, message: "This file has a .docx name but isn't a Word document." };
    }
    case 'txt':
    case 'md':
    case 'csv': {
      const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
      if (!utf16 && head.includes(0)) {
        return { ok: false, message: 'This file looks binary, not text. Check that it is the right file.' };
      }
      return ok(fromName);
    }
  }
}
