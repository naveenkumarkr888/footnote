import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { askSchema, type MessageDTO, type MessageStatus } from '@footnote/shared';
import type { AppContext } from '../context';
import type { Tx } from '../db/client';
import { authUser } from '../auth/middleware';
import {
  conversations,
  documents,
  messages,
  messageSources,
  type ConversationRow,
  type MessageMeta,
  type StoredCitation,
} from '../db/schema';
import { withTenant } from '../db/tenant';
import { AppError, notFound } from '../http/errors';
import { uuidParam, validate } from '../http/validate';
import { AiError, type LlmClient } from '../ai/types';
import { buildAnswerMessages, NO_ANSWER_SENTINEL } from '../ai/prompts';
import { isForeignKeyViolation } from '../lib/pg-errors';
import {
  fuse,
  hybridSearch,
  loadLibrary,
  rerank,
  samplePassages,
  selectContext,
  type Library,
  type Passage,
  type ScopeDocument,
} from '../retrieval/search';
import { chitchatReply, planQuery, type QueryPlan } from './planner';
import { cleanCitations, SentinelGate, verifyAnswer } from './verify';
import { loadHistory, type History } from './history';
import { currentVersionsFor, toMessageDTO } from './dto';
import { DEFAULT_CONVERSATION_TITLE, titleFromQuestion } from './conversations';
import { openEventStream, type EventStream } from './sse';

const RERANK_POOL = 24;
const OVERVIEW_MAX_DOCUMENTS = 6;
const OVERVIEW_PASSAGES = 8;
const ANSWER_MAX_TOKENS = 1500;

export const REPLIES = {
  noDocuments:
    "You haven't uploaded any documents yet. Upload a PDF, Word, text, Markdown or CSV file, then ask me about it.",
  scopeDeleted:
    'The documents this chat was limited to have been deleted. Choose other documents for this chat, or start a new one.',
  processing: 'Your documents are still being processed. Try again in a moment.',
  noneReady:
    "None of the documents in this chat could be processed, so there's nothing to search yet. The documents page shows what went wrong.",
  notFound:
    "I couldn't find the answer to that in your documents. Try rephrasing the question, or check that the document that covers it has been uploaded.",
  notFoundScoped:
    "I couldn't find the answer to that in the documents selected for this chat. Try rephrasing the question, or include more documents.",
};

type DraftStatus = Exclude<MessageStatus, 'complete' | 'redacted'>;

interface Draft {
  status: DraftStatus;
  content: string;
  citations: StoredCitation[];
  /** Every document whose text reached the model for this answer. */
  sourceDocumentIds: string[];
  meta: MessageMeta;
}

interface PartialAnswer {
  text: string;
  sources: StoredCitation[];
  sourceDocumentIds: string[];
}

const info = (content: string, meta: MessageMeta = {}): Draft => ({
  status: 'info',
  content,
  citations: [],
  sourceDocumentIds: [],
  meta,
});

/**
 * POST /conversations/:id/messages, streamed as server-sent events.
 *
 *   1. Save the question; load history and the documents in scope (short transaction).
 *   2. Plan: classify the message and rewrite follow-ups into a standalone query.
 *   3. Retrieve: hybrid search over current versions, fuse, rerank, pick the context.
 *   4. Generate: stream the answer, holding back a possible NO_ANSWER.
 *   5. Verify citations and figures, then save the answer with the documents it drew on.
 *
 * No database transaction is held open while the model is working.
 */
export async function handleAsk(ctx: AppContext, req: Request, res: Response): Promise<void> {
  const user = authUser(req);
  const conversationId = uuidParam(req.params.id, 'Conversation');
  const { content: question } = validate(askSchema, req.body);
  const llm = ctx.ai.llm;
  if (!llm) {
    throw new AppError(
      'AI_UNAVAILABLE',
      'Answering is unavailable because no AI provider is configured on the server.',
    );
  }

  const prep = await withTenant(ctx.db, user.id, async (tx) => {
    const [conversation] = await tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, user.id)))
      .for('update');
    if (!conversation) throw notFound('Conversation');
    const history = await loadHistory(tx, user.id, conversationId);
    const library = await loadLibrary(tx, user.id, conversation.documentIds);
    const [userMessage] = await tx
      .insert(messages)
      .values({ conversationId, userId: user.id, role: 'user', content: question, status: 'complete' })
      .returning();
    if (!userMessage) throw new Error('message insert returned nothing');
    const firstQuestion = history.turns.length === 0 && conversation.title === DEFAULT_CONVERSATION_TITLE;
    await tx
      .update(conversations)
      .set({ updatedAt: new Date(), ...(firstQuestion ? { title: titleFromQuestion(question) } : {}) })
      .where(eq(conversations.id, conversationId));
    return { conversation, history, library, userMessage };
  });

  const started = Date.now();
  const stream = openEventStream(res);
  const assistantId = randomUUID();
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) controller.abort();
  });
  stream.send({
    type: 'start',
    userMessage: toMessageDTO(prep.userMessage, new Map()),
    assistantMessageId: assistantId,
  });

  const partial: PartialAnswer = { text: '', sources: [], sourceDocumentIds: [] };
  let draft: Draft;
  let failure: AppError | null = null;
  try {
    draft = await compose(ctx, {
      userId: user.id,
      question,
      conversation: prep.conversation,
      history: prep.history,
      library: prep.library,
      llm,
      signal: controller.signal,
      emit: stream.send,
      partial,
    });
    // The Groq SDK ends an aborted stream quietly instead of throwing, so a
    // stop can arrive here looking like a finished answer. Keep what was
    // written, marked as stopped, rather than verifying a fragment.
    if (controller.signal.aborted) draft = stoppedDraft(partial);
  } catch (err) {
    if (controller.signal.aborted) {
      draft = stoppedDraft(partial);
    } else {
      failure = userFacingError(err);
      if (err instanceof AiError) ctx.logger.warn({ err, kind: err.kind }, 'answer generation failed');
      else ctx.logger.error({ err }, 'answer generation failed');
      draft = {
        status: 'error',
        content: failure.message,
        citations: [],
        sourceDocumentIds: partial.sourceDocumentIds,
        meta: {},
      };
    }
  }
  draft.meta.latencyMs = Date.now() - started;

  let saved: MessageDTO | null = null;
  try {
    saved = await persistAnswer(ctx, user.id, conversationId, assistantId, prep.userMessage.id, draft);
  } catch (err) {
    if (isForeignKeyViolation(err)) ctx.logger.info({ conversationId }, 'conversation deleted while answering');
    else ctx.logger.error({ err }, 'could not save answer');
  }

  if (failure) stream.send({ type: 'error', error: failure.toBody(), ...(saved ? { message: saved } : {}) });
  else if (saved) stream.send({ type: 'done', message: saved });
  else stream.send({ type: 'error', error: new AppError('INTERNAL', 'The answer could not be saved.').toBody() });
  stream.close();
  ctx.logger.info(
    {
      conversationId,
      status: saved?.status ?? draft.status,
      queryType: draft.meta.queryType,
      sources: draft.citations.length,
      ms: draft.meta.latencyMs,
      model: draft.meta.model,
    },
    'question answered',
  );
}

interface ComposeInput {
  userId: string;
  question: string;
  conversation: ConversationRow;
  history: History;
  library: Library;
  llm: LlmClient;
  signal: AbortSignal;
  emit: EventStream['send'];
  partial: PartialAnswer;
}

async function compose(ctx: AppContext, input: ComposeInput): Promise<Draft> {
  const { library, question, userId, signal } = input;
  const scoped = input.conversation.documentIds !== null;
  if (library.totalCount === 0) return info(REPLIES.noDocuments);
  if (scoped && library.inScopeCount === 0) return info(REPLIES.scopeDeleted);
  if (library.ready.length === 0) return info(library.processingCount > 0 ? REPLIES.processing : REPLIES.noneReady);

  input.emit({ type: 'status', stage: 'understanding' });
  const plan = await planQuery(ctx, {
    question,
    history: input.history.turns,
    documentTitles: library.ready.map((d) => d.title),
    signal,
  });
  const meta: MessageMeta = { queryType: plan.type, searchedDocumentCount: library.ready.length };
  if (plan.type === 'chitchat') return info(chitchatReply(question), meta);

  input.emit({ type: 'status', stage: 'searching' });
  const vector = await ctx.ai.embedder.embedQuery(plan.query);
  let passages: Passage[];
  if (plan.type === 'overview') {
    passages = await withTenant(ctx.db, userId, async (tx) => {
      const docs = await overviewDocuments(tx, userId, plan, vector, library.ready);
      const perDocument =
        docs.length === 1 ? OVERVIEW_PASSAGES : Math.max(1, Math.floor(OVERVIEW_PASSAGES / docs.length));
      return samplePassages(tx, userId, docs, perDocument);
    });
  } else {
    const candidates = await withTenant(ctx.db, userId, (tx) =>
      hybridSearch(tx, {
        userId,
        versionIds: library.ready.map((d) => d.versionId),
        query: plan.query,
        vector,
        limit: ctx.config.RETRIEVAL_CANDIDATES,
      }),
    );
    input.emit({ type: 'status', stage: 'reading' });
    const ranked = await rerank(ctx.ai.reranker, plan.query, fuse(candidates).slice(0, RERANK_POOL));
    const selection = selectContext(ranked, { limit: ctx.config.CONTEXT_CHUNKS, reranked: ctx.ai.reranker !== null });
    ctx.logger.debug(
      { candidates: candidates.length, topScore: selection.topScore, abstain: selection.abstain },
      'retrieval',
    );
    passages = selection.abstain ? [] : selection.passages;
  }
  if (passages.length === 0) return { ...notFoundDraft(scoped), meta };

  const sources: StoredCitation[] = passages.map((p, i) => ({
    n: i + 1,
    chunkId: p.chunkId,
    documentId: p.documentId,
    versionId: p.versionId,
    versionNumber: p.versionNumber,
    documentTitle: p.documentTitle,
    pageStart: p.pageStart,
    pageEnd: p.pageEnd,
    headingPath: p.headingPath,
    text: p.content,
  }));
  const sourceDocumentIds = [...new Set([...sources.map((s) => s.documentId), ...input.history.sourceDocumentIds])];
  input.partial.sources = sources;
  input.partial.sourceDocumentIds = sourceDocumentIds;
  input.emit({ type: 'sources', sources: sources.map((s) => ({ ...s, superseded: false })) });
  input.emit({ type: 'status', stage: 'writing' });

  const handle = await input.llm.stream({
    models: [...new Set([ctx.config.GROQ_CHAT_MODEL, ctx.config.GROQ_FALLBACK_MODEL])],
    messages: buildAnswerMessages({ question, standaloneQuery: plan.query, sources, history: input.history.turns }),
    maxTokens: ANSWER_MAX_TOKENS,
    temperature: 0.1,
    signal,
  });
  const gate = new SentinelGate((text) => input.emit({ type: 'delta', text }));
  for await (const delta of handle.deltas) {
    input.partial.text += delta;
    gate.push(delta);
  }
  const result = await handle.result;
  meta.model = result.model;
  meta.promptTokens = result.usage.promptTokens;
  meta.completionTokens = result.usage.completionTokens;

  const verdict = verifyAnswer(input.partial.text, sources, question);
  if (verdict.status === 'not_found') {
    return {
      status: 'not_found',
      content: verdict.content || (scoped ? REPLIES.notFoundScoped : REPLIES.notFound),
      citations: [],
      sourceDocumentIds,
      meta,
    };
  }
  return {
    status: verdict.status,
    content: verdict.content,
    citations: sources.filter((s) => verdict.cited.includes(s.n)),
    sourceDocumentIds,
    meta: verdict.notice ? { ...meta, notice: verdict.notice } : meta,
  };
}

function notFoundDraft(scoped: boolean): Draft {
  return {
    status: 'not_found',
    content: scoped ? REPLIES.notFoundScoped : REPLIES.notFound,
    citations: [],
    sourceDocumentIds: [],
    meta: {},
  };
}

/** Which documents a "summarize ..." question is about. */
async function overviewDocuments(
  tx: Tx,
  userId: string,
  plan: QueryPlan,
  vector: number[],
  ready: ScopeDocument[],
): Promise<ScopeDocument[]> {
  if (ready.length === 1) return ready;
  const query = plan.query.toLowerCase();
  const recent = [...ready].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  const named = recent.filter((d) => d.title.length >= 3 && query.includes(d.title.toLowerCase()));
  if (named.length > 0) return named.slice(0, OVERVIEW_MAX_DOCUMENTS);
  if (/\b(?:documents|docs|files|everything|all)\b/.test(query)) return recent.slice(0, OVERVIEW_MAX_DOCUMENTS);
  const hits = fuse(
    await hybridSearch(tx, { userId, versionIds: ready.map((d) => d.versionId), query: plan.query, vector, limit: 10 }),
  );
  const best = hits[0] ? ready.find((d) => d.id === hits[0]!.documentId) : undefined;
  return [best ?? recent[0]!];
}

function stoppedDraft(partial: PartialAnswer): Draft {
  const raw = partial.text.trim();
  const { text, cited } = cleanCitations(raw.startsWith(NO_ANSWER_SENTINEL) ? '' : raw, partial.sources.length);
  return {
    status: 'stopped',
    content: text,
    citations: partial.sources.filter((s) => cited.includes(s.n)),
    sourceDocumentIds: partial.sourceDocumentIds,
    meta: {},
  };
}

function waitPhrase(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return 'in a moment';
  if (seconds < 90) return `in about ${Math.ceil(seconds)} seconds`;
  if (seconds < 90 * 60) return `in about ${Math.ceil(seconds / 60)} minutes`;
  return `in about ${Math.ceil(seconds / 3600)} hours`;
}

export function userFacingError(err: unknown): AppError {
  if (err instanceof AiError) {
    switch (err.kind) {
      case 'rate_limited':
        return new AppError(
          'RATE_LIMITED',
          `The AI service is at its usage limit right now. Please try again ${waitPhrase(err.retryAfterSeconds)}.`,
          { retryAfterSeconds: err.retryAfterSeconds },
        );
      case 'auth':
        return new AppError(
          'AI_UNAVAILABLE',
          'The AI service rejected the server credentials. Please contact the site owner.',
        );
      case 'timeout':
        return new AppError('AI_UNAVAILABLE', 'The AI service took too long to respond. Please try again.');
      default:
        return new AppError('AI_UNAVAILABLE', 'The AI service is temporarily unavailable. Please try again shortly.');
    }
  }
  if (err instanceof AppError) return err;
  return new AppError('INTERNAL', 'Something went wrong while answering. Please try again.');
}

async function persistAnswer(
  ctx: AppContext,
  userId: string,
  conversationId: string,
  assistantId: string,
  replyTo: string,
  draft: Draft,
): Promise<MessageDTO> {
  return withTenant(ctx.db, userId, async (tx) => {
    let status: MessageStatus = draft.status;
    let content = draft.content;
    let citations = draft.citations;
    let meta: MessageMeta = { ...draft.meta, replyTo };
    let linked = draft.sourceDocumentIds;
    if (linked.length > 0) {
      // Locks the source documents against deletion until this answer is saved and linked.
      const alive = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.userId, userId), inArray(documents.id, linked)))
        .for('key share');
      if (alive.length !== linked.length) {
        // A source was deleted while the answer was being written: keep nothing derived from it.
        status = 'redacted';
        content = '';
        citations = [];
        meta = { replyTo };
        linked = [];
      }
    }
    const [row] = await tx
      .insert(messages)
      .values({
        id: assistantId,
        conversationId,
        userId,
        role: 'assistant',
        content,
        status,
        citations,
        meta,
        redactedAt: status === 'redacted' ? new Date() : null,
      })
      .returning();
    if (!row) throw new Error('message insert returned nothing');
    if (linked.length > 0) {
      await tx
        .insert(messageSources)
        .values(linked.map((documentId) => ({ messageId: assistantId, documentId, userId })));
    }
    await tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));
    return toMessageDTO(row, await currentVersionsFor(tx, citations));
  });
}
