import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { ConversationDetailResponse, ConversationDTO, UpdateConversationInput } from '@footnote/shared';
import type { AppContext } from '../context';
import type { Tx } from '../db/client';
import { conversations, documents, messages } from '../db/schema';
import { withTenant } from '../db/tenant';
import { AppError, notFound } from '../http/errors';
import { currentVersionsFor, toConversationDTO, toMessageDTO } from './dto';

export const DEFAULT_CONVERSATION_TITLE = 'New chat';

/** A chat limited to some documents: every id must be one of the user's documents. Empty means all. */
async function checkScope(tx: Tx, userId: string, ids: string[] | null | undefined): Promise<string[] | null> {
  if (!ids || ids.length === 0) return null;
  const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
  const found = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.userId, userId), inArray(documents.id, unique)));
  if (found.length !== unique.length) {
    const message = 'Some of the selected documents no longer exist.';
    throw new AppError('VALIDATION_ERROR', message, { details: { fields: { documentIds: message } } });
  }
  return unique;
}

export async function listConversations(ctx: AppContext, userId: string): Promise<ConversationDTO[]> {
  return withTenant(ctx.db, userId, async (tx) => {
    const rows = await tx
      .select()
      .from(conversations)
      .where(eq(conversations.userId, userId))
      .orderBy(desc(conversations.updatedAt))
      .limit(500);
    return rows.map(toConversationDTO);
  });
}

export async function createConversation(
  ctx: AppContext,
  userId: string,
  documentIds: string[] | null | undefined,
): Promise<ConversationDTO> {
  return withTenant(ctx.db, userId, async (tx) => {
    const scope = await checkScope(tx, userId, documentIds);
    const [row] = await tx.insert(conversations).values({ userId, documentIds: scope }).returning();
    if (!row) throw new Error('conversation insert returned nothing');
    return toConversationDTO(row);
  });
}

export async function getConversation(
  ctx: AppContext,
  userId: string,
  id: string,
): Promise<ConversationDetailResponse> {
  return withTenant(ctx.db, userId, async (tx) => {
    const [conv] = await tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));
    if (!conv) throw notFound('Conversation');
    const rows = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, id), eq(messages.userId, userId)))
      .orderBy(asc(messages.createdAt));
    const current = await currentVersionsFor(
      tx,
      rows.flatMap((m) => m.citations),
    );
    return { conversation: toConversationDTO(conv), messages: rows.map((m) => toMessageDTO(m, current)) };
  });
}

export async function updateConversation(
  ctx: AppContext,
  userId: string,
  id: string,
  input: UpdateConversationInput,
): Promise<ConversationDTO> {
  return withTenant(ctx.db, userId, async (tx) => {
    const values: Partial<typeof conversations.$inferInsert> = { updatedAt: new Date() };
    if (input.title !== undefined) values.title = input.title;
    if (input.documentIds !== undefined) values.documentIds = await checkScope(tx, userId, input.documentIds);
    const [row] = await tx
      .update(conversations)
      .set(values)
      .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
      .returning();
    if (!row) throw notFound('Conversation');
    return toConversationDTO(row);
  });
}

export async function deleteConversation(ctx: AppContext, userId: string, id: string): Promise<void> {
  await withTenant(ctx.db, userId, async (tx) => {
    const deleted = await tx
      .delete(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
      .returning({ id: conversations.id });
    if (deleted.length === 0) throw notFound('Conversation');
  });
}

/** "What is the notice period for ..." -> a short title for the sidebar. */
export function titleFromQuestion(question: string): string {
  const flat = question.replace(/\s+/g, ' ').trim();
  if (flat.length <= 60) return flat;
  const cut = flat.slice(0, 60);
  const space = cut.lastIndexOf(' ');
  return `${(space > 30 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, '')}${String.fromCharCode(0x2026)}`;
}
