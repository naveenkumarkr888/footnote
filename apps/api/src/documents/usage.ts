import { and, count, eq, ne, sql } from 'drizzle-orm';
import type { UsageDTO } from '@footnote/shared';
import type { AppContext } from '../context';
import type { Tx } from '../db/client';
import { documents, documentVersions } from '../db/schema';
import { withTenant } from '../db/tenant';

/** Storage counts every version that still has its file (superseded versions are purged). */
export async function usageInTx(tx: Tx, userId: string): Promise<{ documentCount: number; storageBytes: number }> {
  const [docs] = await tx.select({ n: count() }).from(documents).where(eq(documents.userId, userId));
  const [bytes] = await tx
    .select({ total: sql<number>`coalesce(sum(${documentVersions.sizeBytes}), 0)::float8` })
    .from(documentVersions)
    .where(and(eq(documentVersions.userId, userId), ne(documentVersions.status, 'superseded')));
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
