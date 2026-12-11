'use client';

import { useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type {
  ApiErrorBody,
  ChatStage,
  ChatStreamEvent,
  CitationDTO,
  ConversationDetailResponse,
  MessageDTO,
} from '@footnote/shared';
import { ApiError } from './api';
import { streamAnswer } from './chat-stream';
import { keys } from './queries';

/**
 * The question being answered right now, per conversation.
 *
 * Kept outside React on purpose: the request keeps running when the user
 * navigates away (the server saves the answer either way), coming back to
 * the chat shows it still streaming, and StrictMode's double effects can't
 * send a question twice. Finished answers move into the React Query cache,
 * which stays the source of truth for everything already saved.
 */
export type TurnPhase = 'sending' | 'streaming' | 'stopped' | 'failed' | 'done';

export interface LiveTurn {
  seq: number;
  question: string;
  /** The saved question, once the server confirms it ('start' event). */
  userMessage: MessageDTO | null;
  assistantId: string | null;
  stage: ChatStage | null;
  /** Passages given to the model; [n] markers in `text` refer to these. */
  sources: CitationDTO[];
  text: string;
  phase: TurnPhase;
  error: ApiErrorBody | null;
}

const turns = new Map<string, LiveTurn>();
const controllers = new Map<string, AbortController>();
const listeners = new Set<() => void>();
let nextSeq = 1;

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function patch(conversationId: string, seq: number, change: Partial<LiveTurn> | ((t: LiveTurn) => Partial<LiveTurn>)) {
  const turn = turns.get(conversationId);
  if (!turn || turn.seq !== seq) return; // a newer question replaced this one
  turns.set(conversationId, { ...turn, ...(typeof change === 'function' ? change(turn) : change) });
  emit();
}

function drop(conversationId: string, seq: number) {
  if (turns.get(conversationId)?.seq !== seq) return;
  turns.delete(conversationId);
  emit();
}

export function useLiveTurn(conversationId: string): LiveTurn | undefined {
  return useSyncExternalStore(
    subscribe,
    () => turns.get(conversationId),
    () => undefined,
  );
}

export function isBusy(turn: LiveTurn | undefined): boolean {
  return turn?.phase === 'sending' || turn?.phase === 'streaming';
}

/** Forget a failed question (the user dismissed it). */
export function dismissTurn(conversationId: string) {
  const turn = turns.get(conversationId);
  if (turn && !isBusy(turn)) drop(conversationId, turn.seq);
}

/** Add saved messages to the cached conversation without refetching it. */
function appendMessages(client: QueryClient, conversationId: string, messages: (MessageDTO | null)[]) {
  const add = messages.filter((m): m is MessageDTO => m !== null);
  const updated = client.setQueryData<ConversationDetailResponse>(keys.conversation(conversationId), (old) => {
    if (!old) return old;
    const known = new Set(old.messages.map((m) => m.id));
    return { ...old, messages: [...old.messages, ...add.filter((m) => !known.has(m.id))] };
  });
  if (!updated) void client.invalidateQueries({ queryKey: keys.conversation(conversationId) });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * After a stop or a dropped connection the server still saves what it had.
 * Refetch until that message shows up, then let the saved copy take over.
 */
async function reconcile(client: QueryClient, conversationId: string, seq: number) {
  for (const delay of [500, 1500, 4000]) {
    await sleep(delay);
    const turn = turns.get(conversationId);
    if (!turn || turn.seq !== seq) return;
    await client.invalidateQueries({ queryKey: keys.conversation(conversationId) });
    const data = client.getQueryData<ConversationDetailResponse>(keys.conversation(conversationId));
    if (turn.assistantId && data?.messages.some((m) => m.id === turn.assistantId)) {
      drop(conversationId, seq);
      return;
    }
  }
  // Nothing was saved for a question stopped before it started; the cache already shows the truth.
  if (turns.get(conversationId)?.seq === seq && turns.get(conversationId)?.phase === 'stopped') {
    drop(conversationId, seq);
  }
  void client.invalidateQueries({ queryKey: keys.conversations });
}

export function ask(client: QueryClient, conversationId: string, question: string): void {
  // A stopped or broken answer before this one may not be in the cache yet; refresh after this answer.
  const previous = turns.get(conversationId);
  const refreshAfter = previous !== undefined && previous.phase !== 'done';
  controllers.get(conversationId)?.abort();
  const controller = new AbortController();
  controllers.set(conversationId, controller);
  const seq = nextSeq++;
  turns.set(conversationId, {
    seq,
    question,
    userMessage: null,
    assistantId: null,
    stage: null,
    sources: [],
    text: '',
    phase: 'sending',
    error: null,
  });
  emit();

  const settle = (message: MessageDTO, error: ApiErrorBody | null) => {
    const turn = turns.get(conversationId);
    if (!turn || turn.seq !== seq) return;
    appendMessages(client, conversationId, [turn.userMessage, message]);
    patch(conversationId, seq, { phase: 'done', error });
    // The saved copy renders from the cache; drop the live one once that has happened.
    setTimeout(() => drop(conversationId, seq), 0);
    void client.invalidateQueries({ queryKey: keys.conversations });
    if (refreshAfter) void client.invalidateQueries({ queryKey: keys.conversation(conversationId) });
  };

  const onEvent = (event: ChatStreamEvent) => {
    switch (event.type) {
      case 'start':
        patch(conversationId, seq, {
          userMessage: event.userMessage,
          assistantId: event.assistantMessageId,
          phase: 'streaming',
        });
        // The first question names the chat; refresh the sidebar.
        void client.invalidateQueries({ queryKey: keys.conversations });
        break;
      case 'status':
        patch(conversationId, seq, { stage: event.stage });
        break;
      case 'sources':
        patch(conversationId, seq, { sources: event.sources });
        break;
      case 'delta':
        patch(conversationId, seq, (t) => ({ text: t.text + event.text, stage: 'writing' }));
        break;
      case 'done':
        settle(event.message, null);
        break;
      case 'error':
        if (event.message) settle(event.message, event.error);
        else patch(conversationId, seq, { phase: 'failed', error: event.error });
        break;
    }
  };

  const fail = (error: ApiErrorBody) => {
    const turn = turns.get(conversationId);
    if (!turn || turn.seq !== seq || turn.phase === 'done' || turn.phase === 'failed') return;
    patch(conversationId, seq, { phase: 'failed', error });
    // Once the question was saved, the server finishes (or stops) on its own; pick that up.
    if (turn.userMessage) void reconcile(client, conversationId, seq);
  };

  streamAnswer(conversationId, question, onEvent, controller.signal)
    .then(() => fail({ code: 'INTERNAL', message: 'The connection was interrupted before the answer finished.' }))
    .catch((err: unknown) => {
      if (controller.signal.aborted) return; // stop() already handled it
      fail(
        err instanceof ApiError
          ? err.body
          : { code: 'INTERNAL', message: "Can't reach the server. Check your connection and try again." },
      );
    })
    .finally(() => {
      if (controllers.get(conversationId) === controller) controllers.delete(conversationId);
    });
}

/** Stop generating. The server keeps the partial answer, marked as stopped. */
export function stop(client: QueryClient, conversationId: string) {
  const turn = turns.get(conversationId);
  if (!turn || !isBusy(turn)) return;
  controllers.get(conversationId)?.abort();
  controllers.delete(conversationId);
  patch(conversationId, turn.seq, { phase: 'stopped' });
  void reconcile(client, conversationId, turn.seq);
}
