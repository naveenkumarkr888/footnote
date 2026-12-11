import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../db/client';
import { messages, messageSources, type MessageRow } from '../db/schema';
import { currentVersionsFor } from './dto';
import { stripCitations } from './verify';

export interface HistoryTurn {
  question: string;
  answer: string;
}

export interface History {
  turns: HistoryTurn[];
  /**
   * Documents behind the earlier answers included in the prompt. A new answer
   * inherits them: if one is deleted, answers that saw its content through
   * the conversation are redacted too.
   */
  sourceDocumentIds: string[];
}

const USABLE = new Set(['answered', 'unverified', 'not_found', 'info']);

/** The last few question/answer pairs, for resolving follow-ups. */
export async function loadHistory(tx: Tx, userId: string, conversationId: string, maxTurns = 3): Promise<History> {
  const recent = await tx
    .select()
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.userId, userId)))
    .orderBy(desc(messages.createdAt))
    .limit(maxTurns * 4);
  recent.reverse();

  const answers = new Map<string, MessageRow>();
  for (const m of recent) if (m.role === 'assistant' && m.meta.replyTo) answers.set(m.meta.replyTo, m);
  const turns = recent
    .filter((m) => m.role === 'user')
    .slice(-maxTurns)
    .map((q) => ({ question: q.content, answer: answers.get(q.id) ?? null }));

  const current = await currentVersionsFor(
    tx,
    turns.flatMap((t) => t.answer?.citations ?? []),
  );
  const included: string[] = [];
  const out = turns.map(({ question, answer }): HistoryTurn => {
    if (!answer || !USABLE.has(answer.status)) return { question, answer: '(no answer)' };
    // Facts from a replaced version must not leak into new answers through the conversation.
    if (answer.citations.some((c) => current.get(c.documentId) !== c.versionId)) {
      return { question, answer: '(omitted: based on a document version that has since been replaced)' };
    }
    included.push(answer.id);
    const text = stripCitations(answer.content);
    return { question, answer: text.length > 1500 ? `${text.slice(0, 1500)}...` : text };
  });

  const sources = included.length
    ? await tx
        .select({ documentId: messageSources.documentId })
        .from(messageSources)
        .where(inArray(messageSources.messageId, included))
    : [];
  return { turns: out, sourceDocumentIds: [...new Set(sources.map((s) => s.documentId))] };
}
