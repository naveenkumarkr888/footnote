import { z } from 'zod';
import type { FileType } from './files';

/**
 * Version lifecycle:
 *   queued -> processing -> ready        (becomes the document's current version)
 *                        -> failed       (the previous current version stays live)
 *   ready  -> superseded                 (a newer version became current; its text and
 *                                         search index are purged at that moment)
 */
export const VERSION_STATUSES = ['queued', 'processing', 'ready', 'failed', 'superseded'] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const SUMMARY_STATUSES = ['pending', 'ready', 'failed', 'skipped'] as const;
export type SummaryStatus = (typeof SUMMARY_STATUSES)[number];

export interface DocumentOverview {
  documentType: string;
  summary: string;
  keyPoints: string[];
  suggestedQuestions: string[];
}

export interface DocumentVersionDTO {
  id: string;
  versionNumber: number;
  filename: string;
  sizeBytes: number;
  status: VersionStatus;
  /** 0-100 while processing. */
  progress: number;
  /** User-facing reason when status is `failed`. */
  error: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  /** Things the user should know about extraction quality, e.g. scanned pages. */
  warnings: string[];
  createdAt: string;
  processedAt: string | null;
  supersededAt: string | null;
}

export interface DocumentDTO {
  id: string;
  title: string;
  fileType: FileType;
  createdAt: string;
  updatedAt: string;
  /** The version answers come from. Null until the first version finishes processing. */
  currentVersion: DocumentVersionDTO | null;
  /** The newest upload. Differs from currentVersion while a replacement is processing or failed. */
  latestVersion: DocumentVersionDTO;
  summaryStatus: SummaryStatus;
  overview: DocumentOverview | null;
}

export interface DocumentDetailDTO extends DocumentDTO {
  /** All versions, newest first. Superseded versions keep metadata only. */
  versions: DocumentVersionDTO[];
}

export interface DocumentListResponse {
  documents: DocumentDTO[];
}

/** What to do when an upload has the same name as an existing document. */
export const UPLOAD_CONFLICT_MODES = ['ask', 'new_version', 'keep_both'] as const;
export type UploadConflictMode = (typeof UPLOAD_CONFLICT_MODES)[number];

export const renameDocumentSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200, 'Title is too long'),
});
export type RenameDocumentInput = z.infer<typeof renameDocumentSchema>;

/** Details attached to a DOCUMENT_EXISTS error so the UI can offer "new version" vs "keep both". */
export interface DocumentExistsDetails {
  documentId: string;
  title: string;
  [key: string]: unknown;
}

/** Simple, derived status for badges in the UI. */
export type DocumentDisplayStatus =
  | { kind: 'processing'; progress: number }
  | { kind: 'ready' }
  | { kind: 'updating'; progress: number; nextVersion: number }
  | { kind: 'update_failed'; error: string | null; failedVersion: number }
  | { kind: 'failed'; error: string | null };

export function documentDisplayStatus(doc: DocumentDTO): DocumentDisplayStatus {
  const { currentVersion: current, latestVersion: latest } = doc;
  const latestIsCurrent = current !== null && current.id === latest.id;
  if (latestIsCurrent) return { kind: 'ready' };
  const inFlight = latest.status === 'queued' || latest.status === 'processing';
  if (current) {
    if (inFlight)
      return { kind: 'updating', progress: latest.progress, nextVersion: latest.versionNumber };
    if (latest.status === 'failed')
      return { kind: 'update_failed', error: latest.error, failedVersion: latest.versionNumber };
    return { kind: 'ready' };
  }
  if (inFlight) return { kind: 'processing', progress: latest.progress };
  return { kind: 'failed', error: latest.error };
}
