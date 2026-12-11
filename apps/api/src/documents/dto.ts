import type { DocumentDetailDTO, DocumentDTO, DocumentVersionDTO, FileType } from '@footnote/shared';
import type { DocumentRow, DocumentVersionRow } from '../db/schema';

export function toVersionDTO(v: DocumentVersionRow): DocumentVersionDTO {
  return {
    id: v.id,
    versionNumber: v.versionNumber,
    filename: v.filename,
    sizeBytes: v.sizeBytes,
    status: v.status,
    progress: v.progress,
    error: v.error,
    pageCount: v.pageCount,
    chunkCount: v.chunkCount,
    warnings: v.warnings,
    createdAt: v.createdAt.toISOString(),
    processedAt: v.processedAt?.toISOString() ?? null,
    supersededAt: v.supersededAt?.toISOString() ?? null,
  };
}

/** `versions` must contain at least the document's current and latest versions. */
export function toDocumentDTO(doc: DocumentRow, versions: DocumentVersionRow[]): DocumentDTO {
  const own = versions.filter((v) => v.documentId === doc.id);
  const latest = own.reduce<DocumentVersionRow | undefined>(
    (best, v) => (!best || v.versionNumber > best.versionNumber ? v : best),
    undefined,
  );
  if (!latest) throw new Error(`document ${doc.id} has no versions`);
  const current = doc.currentVersionId ? own.find((v) => v.id === doc.currentVersionId) : undefined;
  return {
    id: doc.id,
    title: doc.title,
    fileType: doc.fileType as FileType,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    currentVersion: current ? toVersionDTO(current) : null,
    latestVersion: toVersionDTO(latest),
    summaryStatus: current?.summaryStatus ?? 'pending',
    overview: current?.overview ?? null,
  };
}

export function toDocumentDetailDTO(doc: DocumentRow, versions: DocumentVersionRow[]): DocumentDetailDTO {
  return {
    ...toDocumentDTO(doc, versions),
    versions: versions
      .filter((v) => v.documentId === doc.id)
      .sort((a, b) => b.versionNumber - a.versionNumber)
      .map(toVersionDTO),
  };
}
