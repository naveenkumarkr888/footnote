import { count, eq, sql } from 'drizzle-orm';
import type { UsageDTO } from '@footnote/shared';
import type { AppContext } from '../context';
import type { Tx } from '../db/client';
import { documentFiles, documents, documentVersions } from '../db/schema';
import { withTenant } from '../db/tenant';

/** Storage counts the original files still stored (a superseded version's file is purged). */
export async function usageInTx(tx: Tx, userId: string): Promise<{ documentCount: number; storageBytes: number }> {
  const [docs] = await tx.select({ n: count() }).from(documents).where(eq(documents.userId, userId));
  const [bytes] = await tx
    .select({ total: sql<number>`coalesce(sum(${documentVersions.sizeBytes}), 0)::float8` })
    .from(documentVersions)
    .innerJoin(documentFiles, eq(documentFiles.versionId, documentVersions.id))
    .where(eq(documentVersions.userId, userId));
  return { documentCount: docs?.n ?? 0, storageBytes: Number(bytes?.total ?? 0) };
}

export async function getUsage(ctx: AppContext, userId: string): Promise<UsageDTO> {
  const usage = await withTenant(ctx.db, userId, (tx) => usageInTx(tx, userId));
  return {
    ...usage,
    limits: {
      maxDocuments: ctx.config.MAX_DOCUMENTS_PER_USER,
      maxStorageBytes: ctx.config.maxStorageBytesPerUser,
      maxUploadBytes: ctx.config.maxUploadBytes,
      maxPdfPages: ctx.config.MAX_PDF_PAGES,
    },
  };
}
