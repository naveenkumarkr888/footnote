'use client';

import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MessageSquareDashed } from 'lucide-react';
import {
  CITATION_MARKER_RE,
  normalizeCitationMarkers,
  type CitationDTO,
  type ConversationDetailResponse,
  type ConversationDTO,
  type MessageDTO,
} from '@footnote/shared';
import { ApiError, api, errorMessage } from '@/lib/api';
import { ask, isBusy, stop, useLiveTurn, type LiveTurn } from '@/lib/live-turns';
import { keys, useConversation, useConversations, useDocuments } from '@/lib/queries';
import { Composer, type ComposerHandle } from './composer';
import { AssistantMessage, UserMessage, type AssistantView } from './message';
import { ScopePicker } from './scope-picker';
import { SourcePanel } from './source-panel';
import { suggestedQuestions } from './use-start-chat';
import { Spinner } from '../ui/spinner';
import { useToast } from '../ui/toast';

interface OpenSource {
  /** Message id, or 'live' for the answer being written. */
  key: string;
  citations: CitationDTO[];
  n: number;
}

function citedIn(text: string, sources: CitationDTO[]): CitationDTO[] {
  const used = new Set<number>();
  for (const m of normalizeCitationMarkers(text).matchAll(CITATION_MARKER_RE)) {
    for (const n of m[1]!.split(',')) used.add(Number(n.trim()));
  }
  return sources.filter((s) => used.has(s.n));
}

function liveView(turn: LiveTurn): AssistantView | null {
  switch (turn.phase) {
    case 'sending':
    case 'streaming':
      return { status: 'streaming', content: turn.text, citations: turn.sources, notice: null, stage: turn.stage };
    case 'stopped':
      return { status: 'stopped', content: turn.text, citations: citedIn(turn.text, turn.sources), notice: null };
    case 'failed':
      return { status: 'error', content: turn.error?.message ?? '', citations: [], notice: null };
    case 'done':
      return null; // the saved message renders from the cache
  }
}

export function ChatView({ id }: { id: string }) {
  const client = useQueryClient();
  const toast = useToast();
  const detail = useConversation(id);
  const list = useConversations();
  const documents = useDocuments();
  const turn = useLiveTurn(id);
  const busy = isBusy(turn);
  const [source, setSource] = useState<OpenSource | null>(null);
  const composer = useRef<ComposerHandle>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  const conversation = detail.data?.conversation;
  const title = list.data?.find((c) => c.id === id)?.title ?? conversation?.title ?? 'Chat';
  const messages = useMemo(() => detail.data?.messages ?? [], [detail.data]);

  // Saved messages win over the live copy of the same turn.
  const savedIds = useMemo(() => new Set(messages.map((m) => m.id)), [messages]);
  const live = turn && !(turn.assistantId && savedIds.has(turn.assistantId)) ? turn : undefined;
  const liveAnswer = live ? liveView(live) : null;
  const showLiveQuestion = live && !(live.userMessage && savedIds.has(live.userMessage.id));

  // Each answer remembers the question it replied to, for "Retry" and "Ask again".
  const rows = useMemo(() => {
    const out: { message: MessageDTO; question: string | null }[] = [];
    let question: string | null = null;
    for (const m of messages) {
      if (m.role === 'user') question = m.content;
      out.push({ message: m, question: m.role === 'assistant' ? question : null });
    }
    return out;
  }, [messages]);

  const send = useCallback(
    (question: string) => {
      pinned.current = true;
      ask(client, id, question);
    },
    [client, id],
  );

  const scope = useMutation({
    mutationFn: (documentIds: string[] | null) =>
      api<{ conversation: ConversationDTO }>(`/conversations/${id}`, { method: 'PATCH', json: { documentIds } }),
    onSuccess: ({ conversation: updated }) => {
      client.setQueryData<ConversationDetailResponse>(
        keys.conversation(id),
        (old) => old && { ...old, conversation: updated },
      );
      client.setQueryData<ConversationDTO[]>(keys.conversations, (all) => all?.map((c) => (c.id === id ? updated : c)));
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const scopeValue = scope.isPending ? (scope.variables ?? null) : (conversation?.documentIds ?? null);

  // Follow the answer as it streams, unless the user scrolled up to read.
  const onScroll = () => {
    const el = scroller.current;
    if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, live?.text, live?.phase, live?.stage, live?.sources.length, detail.isSuccess]);

  useEffect(() => {
    if (!source) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSource(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [source]);

  if (detail.isPending) {
    return (
      <div className="flex h-full items-center justify-center text-stone-400">
        <Spinner className="size-5" />
      </div>
    );
  }

  if (detail.isError) {
    const missing = detail.error instanceof ApiError && detail.error.status >= 400 && detail.error.status < 500;
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <MessageSquareDashed className="size-8 text-stone-300" aria-hidden />
        <h1 className="mt-4 font-serif text-xl font-semibold">
          {missing ? 'This chat no longer exists' : "Couldn't load this chat"}
        </h1>
        <p className="mt-2 text-sm text-stone-600">
          {missing ? 'It may have been deleted.' : errorMessage(detail.error)}
        </p>
        <div className="mt-5 flex gap-2">
          {!missing && (
            <button
              onClick={() => void detail.refetch()}
              className="rounded-lg px-3 py-2 text-sm font-medium text-stone-700 hover:bg-stone-100"
            >
              Try again
            </button>
          )}
          <Link
            href="/chat"
            className="rounded-lg bg-stone-900 px-3 py-2 text-sm font-medium text-white hover:bg-stone-800"
          >
            Start a new chat
          </Link>
        </div>
      </div>
    );
  }

  const docs = documents.data ?? [];
  const empty = messages.length === 0 && !live;
  const suggestions = empty ? suggestedQuestions(docs, scopeValue) : [];

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="hidden h-14 shrink-0 items-center border-b border-stone-200 px-6 lg:flex">
          <h1 className="truncate text-sm font-semibold text-stone-800" title={title}>
            {title}
          </h1>
        </header>

        <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl space-y-7 px-4 py-8 sm:px-6">
            {empty && (
              <div className="py-16 text-center">
                <p className="font-serif text-2xl font-semibold text-stone-800">Ask your first question</p>
                <p className="mt-2 text-sm text-stone-500">Answers come only from your documents, with sources.</p>
                {suggestions.length > 0 && (
                  <div className="mx-auto mt-6 flex max-w-xl flex-wrap justify-center gap-2">
                    {suggestions.map((q) => (
                      <button
                        key={q}
                        onClick={() => send(q)}
                        className="rounded-xl border border-stone-200 bg-white px-3 py-2 text-left text-sm text-stone-700 hover:border-stone-300 hover:bg-stone-50"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {rows.map(({ message: m, question }) =>
              m.role === 'user' ? (
                <UserMessage key={m.id} content={m.content} />
              ) : (
                <AssistantMessage
                  key={m.id}
                  message={m}
                  activeN={source?.key === m.id ? source.n : null}
                  onCite={(n) => setSource({ key: m.id, citations: m.citations, n })}
                  onRetry={question && !busy ? () => send(question) : undefined}
                />
              ),
            )}

            {live && showLiveQuestion && <UserMessage content={live.question} />}
            {live && liveAnswer && (
              <AssistantMessage
                message={liveAnswer}
                activeN={source?.key === 'live' ? source.n : null}
                onCite={(n) => setSource({ key: 'live', citations: live.sources, n })}
                onRetry={live.phase === 'failed' ? () => send(live.question) : undefined}
              />
            )}
          </div>
        </div>

        <div className="shrink-0 px-4 pb-4 sm:px-6">
          <div className="mx-auto max-w-3xl">
            <Composer
              ref={composer}
              onSend={send}
              onStop={() => stop(client, id)}
              busy={busy}
              autoFocus
              footer={
                <ScopePicker
                  value={scopeValue}
                  onChange={(v) => scope.mutate(v)}
                  documents={docs}
                  disabled={busy || scope.isPending}
                />
              }
            />
            <p className="mt-2 text-center text-xs text-stone-400">
              Answers come only from your documents. Check the sources before relying on anything important.
            </p>
          </div>
        </div>
      </div>

      {source && (
        <>
          <div className="fixed inset-0 z-40 bg-stone-900/20 xl:hidden" onClick={() => setSource(null)} aria-hidden />
          <aside className="fixed inset-y-0 right-0 z-50 w-full max-w-md border-l border-stone-200 shadow-xl xl:static xl:z-auto xl:w-[26rem] xl:max-w-none xl:shadow-none">
            <SourcePanel
              citations={source.citations}
              active={source.n}
              onSelect={(n) => setSource({ ...source, n })}
              onClose={() => setSource(null)}
            />
          </aside>
        </>
      )}
    </div>
  );
}
