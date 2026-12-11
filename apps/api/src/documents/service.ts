import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  titleFromFilename,
  type DocumentDetailDTO,
  type DocumentDTO,
  type UploadConflictMode,
} from '@footnote/shared';
import type { AppContext } from '../context';
import type { Tx } from '../db/client';
import {
  conversations,
  documentFiles,
  documents,
  documentVersions,
  jobs,
  messages,
  messageSources,
  type DocumentRow,
  type DocumentVersionRow,
} from '../db/schema';
import { withTenant } from '../db/tenant';
import { AppError, notFound } from '../http/errors';
import { isUniqueViolation } from '../lib/pg-errors';
import { sniffFile } from '../ingestion/sniff';
import { enqueueJob } from '../jobs/queue';
import { toDocumentDetailDTO, toDocumentDTO } from './dto';
import { usageInTx } from './usage';

/**
 * Document lifecycle for request handlers. Every function runs inside
 * withTenant, so row-level security backs up the explicit user_id filters.
 *
 * Lock order, shared with the ingestion worker: the user's advisory lock,
 * then the document row, then its version rows.
 */

export interface UploadedFile {
  originalname: string;
  buffer: Buffer;
}

export interface UploadOptions {
  onConflict: UploadConflictMode;
  /** Upload as a new version of this document. */
  documentId?: string;
}

/** Strip any path, control characters and excess length from a client-supplied filename. */
export function cleanFilename(name: string): string {
  const base = name
    .replace(/^.*[\\/]/, '')
    .replace(/\p{Cc}/gu, '')
    .trim();
  if (!base) return 'upload';
  if (base.length <= 200) return base;
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 && base.length - dot <= 10 ? base.slice(dot) : '';
  return base.slice(0, 200 - ext.length) + ext;
}

/** Serialize one user's library changes so quota, duplicate and name checks can't race. */
async function lockLibrary(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(1, hashtext(${userId}))`);
}

const titleEquals = (title: string) => sql`lower(${documents.title}) = lower(${title})`;

const LIVE_STATUSES = ['queued', 'processing', 'ready'] as const;

function formatMb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export async function uploadDocument(
  ctx: AppContext,
  userId: string,
  file: UploadedFile,
  opts: UploadOptions,
): Promise<{ document: DocumentDTO; created: boolean }> {
  const filename = cleanFilename(file.originalname);
  const sniffed = sniffFile(filename, file.buffer);
  if (!sniffed.ok) throw new AppError('UNSUPPORTED_FILE', sniffed.message);
  const sha256 = createHash('sha256').update(file.buffer).digest('hex');
  const size = file.buffer.length;

  return withTenant(ctx.db, userId, async (tx) => {
    await lockLibrary(tx, userId);

    let target: DocumentRow | undefined;
    if (opts.documentId) {
      [target] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, opts.documentId), eq(documents.userId, userId)))
        .for('update');
      if (!target) throw notFound('Document');
    }

    // The same bytes can only be in the library once.
    const [duplicate] = await tx
      .select({ documentId: documentVersions.documentId, title: documents.title })
      .from(documentVersions)
      .innerJoin(documents, eq(documents.id, documentVersions.documentId))
      .where(
        and(
          eq(documentVersions.userId, userId),
          eq(documentVersions.sha256, sha256),
          inArray(documentVersions.status, [...LIVE_STATUSES]),
        ),
      )
      .limit(1);
    if (duplicate) {
      const message =
        target && duplicate.documentId === target.id
          ? `"${duplicate.title}" already has this exact file.`
          : `You've already uploaded this file as "${duplicate.title}".`;
      throw new AppError('DUPLICATE_FILE', message, {
        details: { documentId: duplicate.documentId, title: duplicate.title },
      });
    }

    let title = titleFromFilename(filename);
    if (!target) {
      const [existing] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.userId, userId), titleEquals(title)))
        .for('update');
      if (existing) {
        if (opts.onConflict === 'new_version') {
          target = existing;
        } else if (opts.onConflict === 'keep_both') {
          title = await uniqueTitle(tx, userId, title);
        } else {
          throw new AppError('DOCUMENT_EXISTS', `You already have a document called "${existing.title}".`, {
            details: { documentId: existing.id, title: existing.title },
          });
        }
      }
    }

    const usage = await usageInTx(tx, userId);
    if (!target && usage.documentCount >= ctx.config.MAX_DOCUMENTS_PER_USER) {
      throw new AppError(
        'QUOTA_EXCEEDED',
        `You've reached the limit of ${ctx.config.MAX_DOCUMENTS_PER_USER} documents. Delete one to upload more.`,
      );
    }
    if (usage.storageBytes + size > ctx.config.maxStorageBytesPerUser) {
      throw new AppError(
        'QUOTA_EXCEEDED',
        `This upload would go over your ${formatMb(ctx.config.maxStorageBytesPerUser)} storage limit. Delete documents to free up space.`,
      );
    }

    let doc: DocumentRow | undefined;
    let versionNumber: number;
    if (target) {
      const [inFlight] = await tx
        .select({ id: documentVersions.id })
        .from(documentVersions)
        .where(
          and(eq(documentVersions.documentId, target.id), inArray(documentVersions.status, ['queued', 'processing'])),
        )
        .limit(1);
      if (inFlight) {
        throw new AppError(
          'CONFLICT',
          `A new version of "${target.title}" is still processing. Wait for it to finish before uploading another.`,
        );
      }
      // Earlier failed attempts can't be retried once a newer upload exists, so drop their files now.
      const failed = await tx
        .select({ id: documentVersions.id })
        .from(documentVersions)
        .where(and(eq(documentVersions.documentId, target.id), eq(documentVersions.status, 'failed')));
      if (failed.length > 0) {
        await tx.delete(documentFiles).where(
          inArray(
            documentFiles.versionId,
            failed.map((f) => f.id),
          ),
        );
      }
      versionNumber = target.latestVersionNumber + 1;
      [doc] = await tx
        .update(documents)
        .set({ latestVersionNumber: versionNumber, updatedAt: new Date() })
        .where(eq(documents.id, target.id))
        .returning();
    } else {
      versionNumber = 1;
      try {
        [doc] = await tx
          .insert(documents)
          .values({ userId, title, fileType: sniffed.fileType, latestVersionNumber: 1 })
          .returning();
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new AppError('DOCUMENT_EXISTS', `You already have a document called "${title}".`);
        }
        throw err;
      }
    }
    if (!doc) throw new Error('document write returned nothing');

    const [version] = await tx
      .insert(documentVersions)
      .values({
        documentId: doc.id,
        userId,
        versionNumber,
        filename,
        mimeType: sniffed.mimeType,
        sizeBytes: size,
        sha256,
      })
      .returning();
    if (!version) throw new Error('version insert returned nothing');
    await tx.insert(documentFiles).values({ versionId: version.id, userId, data: file.buffer });
    await enqueueJob(tx, { userId, versionId: version.id, type: 'ingest' });

    const versions = await versionsOf(tx, doc.id);
    ctx.logger.info(
      { userId, documentId: doc.id, versionId: version.id, versionNumber, bytes: size, fileType: sniffed.fileType },
      'document uploaded',
    );
    return { document: toDocumentDTO(doc, versions), created: !target };
  });
}

/** "Report" -> "Report (2)", "Report (3)", ... whichever is free. */
async function uniqueTitle(tx: Tx, userId: string, base: string): Promise<string> {
  const stem = base.slice(0, 190);
  const rows = await tx
    .select({ title: documents.title })
    .from(documents)
    .where(and(eq(documents.userId, userId), sql`starts_with(lower(${documents.title}), lower(${stem}))`));
  const taken = new Set(rows.map((r) => r.title.toLowerCase()));
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function versionsOf(tx: Tx, documentId: string): Promise<DocumentVersionRow[]> {
  return tx.select().from(documentVersions).where(eq(documentVersions.documentId, documentId));
}

async function findDocument(tx: Tx, userId: string, id: string, lock = false): Promise<DocumentRow> {
  const query = tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, id), eq(documents.userId, userId)));
  const [doc] = lock ? await query.for('update') : await query;
  if (!doc) throw notFound('Document');
  return doc;
}

export async function listDocuments(ctx: AppContext, userId: string): Promise<DocumentDTO[]> {
  return withTenant(ctx.db, userId, async (tx) => {
    const docs = await tx
      .select()
      .from(documents)
      .where(eq(documents.userId, userId))
      .orderBy(desc(documents.updatedAt));
    if (docs.length === 0) return [];
    const versions = await tx.select().from(documentVersions).where(eq(documentVersions.userId, userId));
    const byDocument = new Map<string, DocumentVersionRow[]>();
    for (const v of versions) {
      const list = byDocument.get(v.documentId);
      if (list) list.push(v);
      else byDocument.set(v.documentId, [v]);
    }
    return docs.map((d) => toDocumentDTO(d, byDocument.get(d.id) ?? []));
  });
}

export async function getDocument(ctx: AppContext, userId: string, id: string): Promise<DocumentDetailDTO> {
  return withTenant(ctx.db, userId, async (tx) => {
    const doc = await findDocument(tx, userId, id);
    return toDocumentDetailDTO(doc, await versionsOf(tx, id));
  });
}

export async function renameDocument(ctx: AppContext, userId: string, id: string, title: string): Promise<DocumentDTO> {
  return withTenant(ctx.db, userId, async (tx) => {
    await lockLibrary(tx, userId);
    await findDocument(tx, userId, id, true);
    const [clash] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.userId, userId), titleEquals(title), ne(documents.id, id)))
      .limit(1);
    if (clash) {
      const message = `You already have a document called "${title}".`;
      throw new AppError('CONFLICT', message, { details: { fields: { title: message } } });
    }
    const [doc] = await tx
      .update(documents)
      .set({ title, updatedAt: new Date() })
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .returning();
    if (!doc) throw notFound('Document');
    return toDocumentDTO(doc, await versionsOf(tx, id));
  });
}

/**
 * Hard delete. In one transaction: blank out every chat answer that had this
 * document in its context (text, citations and quoted passages), then delete
 * the document, which cascades to its versions, original files, chunks,
 * embeddings and pending jobs, and finally drop it from chat scopes.
 * Nothing taken from the document remains anywhere.
 */
export async function deleteDocument(
  ctx: AppContext,
  userId: string,
  id: string,
): Promise<{ redactedMessages: number }> {
  return withTenant(ctx.db, userId, async (tx) => {
    await lockLibrary(tx, userId);
    await findDocument(tx, userId, id, true);
    const redacted = await tx
      .update(messages)
      .set({ content: '', status: 'redacted', citations: [], meta: {}, redactedAt: new Date() })
      .where(
        and(
          eq(messages.userId, userId),
          inArray(
            messages.id,
            tx
              .select({ id: messageSources.messageId })
              .from(messageSources)
              .where(eq(messageSources.documentId, id)),
          ),
        ),
      )
      .returning({ id: messages.id });
    await tx.delete(documents).where(and(eq(documents.id, id), eq(documents.userId, userId)));
    await tx
      .update(conversations)
      .set({ documentIds: sql`array_remove(${conversations.documentIds}, ${id}::uuid)` })
      .where(and(eq(conversations.userId, userId), sql`${id}::uuid = any(${conversations.documentIds})`));
    ctx.logger.info({ userId, documentId: id, redactedMessages: redacted.length }, 'document deleted');
    return { redactedMessages: redacted.length };
  });
}

/** Re-queue the latest upload after it failed (for example, a transient error). */
export async function retryLatestVersion(ctx: AppContext, userId: string, id: string): Promise<DocumentDTO> {
  return withTenant(ctx.db, userId, async (tx) => {
    const doc = await findDocument(tx, userId, id, true);
    const versions = await versionsOf(tx, id);
    const latest = versions.reduce<DocumentVersionRow | undefined>(
      (best, v) => (!best || v.versionNumber > best.versionNumber ? v : best),
      undefined,
    );
    if (!latest || latest.status !== 'failed') {
      throw new AppError('CONFLICT', 'Only a failed upload can be retried.');
    }
    const [file] = await tx
      .select({ versionId: documentFiles.versionId })
      .from(documentFiles)
      .where(eq(documentFiles.versionId, latest.id));
    if (!file) throw new AppError('CONFLICT', 'This upload is no longer stored. Upload the file again.');

    await tx.delete(jobs).where(eq(jobs.versionId, latest.id));
    const [updated] = await tx
      .update(documentVersions)
      .set({ status: 'queued', progress: 0, error: null, processingStartedAt: null })
      .where(eq(documentVersions.id, latest.id))
      .returning();
    await enqueueJob(tx, { userId, versionId: latest.id, type: 'ingest' });
    return toDocumentDTO(
      doc,
      versions.map((v) => (updated && v.id === updated.id ? updated : v)),
    );
  });
}

/** The original file of the version answers come from (or the latest upload, before the first is ready). */
export async function getDocumentFile(
  ctx: AppContext,
  userId: string,
  id: string,
): Promise<{ filename: string; mimeType: string; data: Buffer }> {
  return withTenant(ctx.db, userId, async (tx) => {
    const doc = await findDocument(tx, userId, id);
    const stored = await tx
      .select({ id: documentVersions.id, filename: documentVersions.filename, mimeType: documentVersions.mimeType })
      .from(documentVersions)
      .innerJoin(documentFiles, eq(documentFiles.versionId, documentVersions.id))
      .where(eq(documentVersions.documentId, id))
      .orderBy(desc(documentVersions.versionNumber));
    const pick = stored.find((v) => v.id === doc.currentVersionId) ?? stored[0];
    if (!pick) throw notFound('File');
    const [file] = await tx
      .select({ data: documentFiles.data })
      .from(documentFiles)
      .where(eq(documentFiles.versionId, pick.id));
    if (!file) throw notFound('File');
    return { filename: pick.filename, mimeType: pick.mimeType, data: file.data };
  });
}
