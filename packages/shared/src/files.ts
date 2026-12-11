/** File types the ingestion pipeline understands. Keep in sync with the API's sniffing logic. */
export const FILE_TYPES = ['pdf', 'docx', 'txt', 'md', 'csv'] as const;
export type FileType = (typeof FILE_TYPES)[number];

export const FILE_TYPE_LABELS: Record<FileType, string> = {
  pdf: 'PDF',
  docx: 'Word',
  txt: 'Text',
  md: 'Markdown',
  csv: 'CSV',
};

export const EXTENSION_TO_FILE_TYPE: Record<string, FileType> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.txt': 'txt',
  '.text': 'txt',
  '.md': 'md',
  '.markdown': 'md',
  '.csv': 'csv',
};

/** Value for an <input type="file" accept="..."> element. */
export const UPLOAD_ACCEPT = Object.keys(EXTENSION_TO_FILE_TYPE).join(',');

export function fileTypeFromName(filename: string): FileType | null {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return null;
  return EXTENSION_TO_FILE_TYPE[filename.slice(dot).toLowerCase()] ?? null;
}

/** "Q3 report (final).pdf" -> "Q3 report (final)" */
export function titleFromFilename(filename: string): string {
  const base = filename.replace(/^.*[\\/]/, '');
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const cleaned = stem.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (cleaned || 'Untitled document').slice(0, 200);
}
