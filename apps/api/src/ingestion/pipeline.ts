import { and, eq, inArray, ne } from 'drizzle-orm';
import type { AppContext } from '../context';
import { chunks, documentFiles, documents, documentVersions } from '../db/schema';
import { enqueueJob } from '../jobs/queue';
import { prepareDocument } from './parse';
import { fileTypeFromMime } from './sniff';
import { UnprocessableDocumentError } from './types';
import type { Chunk } from './chunker';

/** Contextual header embedded with each chunk: retrieval sees which document and section it came from. */
export function embeddingText(title: string, chunk: Pick<Chunk, 'headingPath' | 'content'>): string {
  const context = [title, chunk.headingPath].filter(Boolean).join(' > ');
  return `${context}\n\n${chunk.content}`;
}

/**
 * Parse, chunk and embed one uploaded version, then publish it.
 *
 * Publishing is a single transaction: insert the new chunks, point the
 * document at the new version, and purge every older version's chunks and
 * file. Readers see either the old version or the new one, never both, and
 * once the swap commits the old content can't reach an answer again.
 * If processing fails, the previous version simply stays live.
 */
export async function ingestVersion(ctx: AppContext, versionId: string): Promise<void> {
  const [row] = await ctx.db
    .select({
      id: documentVersions.id,
      userId: documentVersions.userId,
      documentId: documentVersions.documentId,
      status: documentVersions.status,
      mimeType: documentVersions.mimeType,
      title: documents.title,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(eq(documentVersions.id, versionId))
    .limit(1);
  if (!row || row.status === 'ready' || row.status === 'superseded') return; // deleted or already done

  const [file] = await ctx.db
    .select({ data: documentFiles.data })
    .from(documentFiles)
    .where(eq(documentFiles.versionId, versionId))
    .limit(1);
  if (!file) return; // deleted while queued
  const fileType = fileTypeFromMime(row.mimeType);
  if (!fileType) throw new UnprocessableDocumentError('Unsupported file type.');

  const progress = progressReporter(ctx, versionId);
  await ctx.db
    .update(documentVersions)
    .set({ status: 'processing', progress: 2, error: null, processingStartedAt: new Date() })
    .where(eq(documentVersions.id, versionId));

  const prepared = await prepareDocument(fileType, file.data, {
    maxPdfPages: ctx.config.MAX_PDF_PAGES,
    onProgress: (f) => progress(5 + f * 30),
  });

  const texts = prepared.chunks.map((c) => embeddingText(row.title, c));
  const vectors: number[][] = [];
  const BATCH = 64;
  for (let i = 0; i < texts.length; i += BATCH) {
    vectors.push(...(await ctx.ai.embedder.embedDocuments(texts.slice(i, i + BATCH))));
    await progress(35 + ((i + BATCH) / texts.length) * 60);
  }

  await ctx.db.transaction(async (tx) => {
    // Same lock order as uploads and deletes (document, then version), so they can't deadlock.
    const [doc] = await tx.select().from(documents).where(eq(documents.id, row.documentId)).for('update');
    if (!doc) return; // deleted while processing
    const [version] = await tx
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, versionId))
      .for('update');
    if (!version || version.status === 'ready' || version.status === 'superseded') return;

    // Idempotent: a re-run after a crash replaces any partial rows.
    await tx.delete(chunks).where(eq(chunks.versionId, versionId));
    const rows = prepared.chunks.map((c, i) => ({
      userId: version.userId,
      documentId: doc.id,
      versionId,
      chunkIndex: c.index,
      content: c.content,
      headingPath: c.headingPath,
      pageStart: c.pageStart,
      pageEnd: c.pageEnd,
      tokenCount: c.tokenCount,
      embedding: vectors[i]!,
    }));
    for (let i = 0; i < rows.length; i += 250) await tx.insert(chunks).values(rows.slice(i, i + 250));

    const now = new Date();
    await tx
      .update(documents)
      .set({ currentVersionId: versionId, fileType, updatedAt: now })
      .where(eq(documents.id, doc.id));
    await tx
      .update(documentVersions)
      .set({
        status: 'ready',
        progress: 100,
        error: null,
        pageCount: prepared.pageCount,
        chunkCount: rows.length,
        warnings: prepared.warnings,
        processedAt: now,
      })
      .where(eq(documentVersions.id, versionId));

    // Purge older versions: text, embeddings and original file. Metadata stays for history.
    const others = await tx
      .select({ id: documentVersions.id, status: documentVersions.status })
      .from(documentVersions)
      .where(and(eq(documentVersions.documentId, doc.id), ne(documentVersions.id, versionId)));
    if (others.length > 0) {
      const ids = others.map((o) => o.id);
      await tx.delete(chunks).where(inArray(chunks.versionId, ids));
      await tx.delete(documentFiles).where(inArray(documentFiles.versionId, ids));
      const replaced = others.filter((o) => o.status === 'ready').map((o) => o.id);
      if (replaced.length > 0) {
        await tx
          .update(documentVersions)
          .set({ status: 'superseded', supersededAt: now, overview: null, summaryStatus: 'skipped' })
          .where(inArray(documentVersions.id, replaced));
      }
    }
    await enqueueJob(tx, { userId: version.userId, versionId, type: 'summarize' });
  });
}

export async function markVersionFailed(ctx: AppContext, versionId: string, message: string): Promise<void> {
  await ctx.db
    .update(documentVersions)
    .set({ status: 'failed', error: message, progress: 0 })
    .where(and(eq(documentVersions.id, versionId), inArray(documentVersions.status, ['queued', 'processing'])));
}

/** Throttled progress writes: at most one per second and only when the value moves. */
function progressReporter(ctx: AppContext, versionId: string) {
  let last = 0;
  let lastAt = 0;
  return async (value: number) => {
    const v = Math.max(0, Math.min(99, Math.round(value)));
    const now = Date.now();
    if (v <= last || (now - lastAt < 1000 && v - last < 10)) return;
    last = v;
    lastAt = now;
    await ctx.db
      .update(documentVersions)
      .set({ progress: v })
      .where(and(eq(documentVersions.id, versionId), eq(documentVersions.status, 'processing')));
  };
}
