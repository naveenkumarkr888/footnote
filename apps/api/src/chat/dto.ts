import { inArray } from 'drizzle-orm';
import type { ConversationDTO, MessageDTO } from '@footnote/shared';
import type { Tx } from '../db/client';
import { documents, type ConversationRow, type MessageRow, type StoredCitation } from '../db/schema';

export function toConversationDTO(c: ConversationRow): ConversationDTO {
  return {
    id: c.id,
    title: c.title,
    documentIds: c.documentIds,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

/** documentId -> its current version id, for flagging citations of replaced versions. */
export type CurrentVersions = Map<string, string | null>;

export async function currentVersionsFor(tx: Tx, citations: StoredCitation[]): Promise<CurrentVersions> {
  const ids = [...new Set(citations.map((c) => c.documentId))];
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: documents.id, versionId: documents.currentVersionId })
    .from(documents)
    .where(inArray(documents.id, ids));
  return new Map(rows.map((r) => [r.id, r.versionId]));
}

export function toMessageDTO(m: MessageRow, current: CurrentVersions): MessageDTO {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    status: m.status,
    citations: m.citations.map((c) => ({ ...c, superseded: current.get(c.documentId) !== c.versionId })),
    notice: m.meta.notice ?? null,
    createdAt: m.createdAt.toISOString(),
  };
}
