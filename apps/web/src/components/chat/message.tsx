'use client';

import { useCallback, useMemo, useState } from 'react';
import { Check, CircleAlert, Copy, EyeOff, History, RotateCcw, SearchX, ShieldAlert, Square } from 'lucide-react';
import type { ChatStage, CitationDTO, MessageStatus } from '@footnote/shared';
import { linkCitations, pagesLabel } from '@/lib/citations';
import { plural } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Markdown } from './markdown';

export function UserMessage({ content }: { content: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-stone-200/70 px-4 py-2.5 text-[15px] leading-6 text-stone-900">
        {content}
      </div>
    </div>
  );
}

export interface AssistantView {
  status: MessageStatus | 'streaming';
  content: string;
  /** Sources the answer may cite: all passages while streaming, the cited ones once saved. */
  citations: CitationDTO[];
  notice: string | null;
  stage?: ChatStage | null;
}

interface AssistantMessageProps {
  message: AssistantView;
  onCite: (n: number) => void;
  /** The citation open in the source panel, if it belongs to this message. */
  activeN?: number | null;
  /** Ask the same question again (after an error, or when sources were replaced). */
  onRetry?: () => void;
}

const STAGES: Record<ChatStage, string> = {
  understanding: 'Understanding your question',
  searching: 'Searching your documents',
  reading: 'Reading',
  writing: 'Writing',
};

const citationLabel = (c: CitationDTO) => {
  const pages = pagesLabel(c.pageStart, c.pageEnd);
  return pages ? `${c.documentTitle}, ${pages}` : c.documentTitle;
};

export function AssistantMessage({ message, onCite, activeN, onRetry }: AssistantMessageProps) {
  const { status, content, citations, notice } = message;
  const byNumber = useMemo(() => new Map(citations.map((c) => [c.n, c])), [citations]);
  const citeLabel = useCallback(
    (n: number) => {
      const c = byNumber.get(n);
      return c ? citationLabel(c) : undefined;
    },
    [byNumber],
  );
  const linked = useMemo(() => linkCitations(content, new Set(byNumber.keys())), [content, byNumber]);

  // While streaming, list only the sources cited so far.
  const shown = useMemo(() => {
    if (status !== 'streaming') return citations;
    const used = new Set([...linked.matchAll(/\(#cite-(\d+)\)/g)].map((m) => Number(m[1])));
    return citations.filter((c) => used.has(c.n));
  }, [status, citations, linked]);

  if (status === 'redacted') {
    return (
      <p className="flex items-center gap-2 text-sm italic text-stone-500">
        <EyeOff className="size-4 shrink-0" aria-hidden />
        This answer was erased because a document it used has been deleted.
      </p>
    );
  }

  if (status === 'error') {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50/60 px-4 py-3 text-sm text-red-800">
        <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p className="flex-1">{content || 'Something went wrong while answering.'}</p>
        {onRetry && (
          <button onClick={onRetry} className="flex shrink-0 items-center gap-1.5 font-medium hover:underline">
            <RotateCcw className="size-3.5" aria-hidden />
            Retry
          </button>
        )}
      </div>
    );
  }

  if (status === 'not_found') {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-stone-200 bg-stone-50 px-4 py-3 text-[15px] leading-7 text-stone-700">
        <SearchX className="mt-1.5 size-4 shrink-0 text-stone-500" aria-hidden />
        <Markdown text={content} className="text-stone-700" />
      </div>
    );
  }

  if (status === 'streaming' && !content) {
    const stage = message.stage ?? 'understanding';
    const label =
      stage === 'reading' && citations.length > 0 ? `Reading ${plural(citations.length, 'passage')}` : STAGES[stage];
    return (
      <div className="flex items-center gap-2.5 text-sm text-stone-500" role="status">
        <span className="flex gap-1" aria-hidden>
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="size-1.5 animate-pulse-soft rounded-full bg-stone-400"
              style={{ animationDelay: `${i * 0.2}s` }}
            />
          ))}
        </span>
        {label}&hellip;
      </div>
    );
  }

  const superseded = status !== 'streaming' && citations.some((c) => c.superseded);

  return (
    <div>
      {status === 'unverified' && (
        <div className="mb-3 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            {notice ??
              "This answer doesn't cite your documents, so it couldn't be checked against them. Verify it before relying on it."}
          </p>
        </div>
      )}

      {content && <Markdown text={linked} onCite={onCite} citeLabel={citeLabel} />}

      {status === 'stopped' && (
        <p className={cn('flex items-center gap-1.5 text-xs font-medium text-stone-500', content && 'mt-2')}>
          <Square className="size-3 fill-current" aria-hidden />
          {content ? 'Stopped' : 'You stopped this answer.'}
        </p>
      )}

      {superseded && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-amber-800">
          <span className="flex items-center gap-1.5">
            <History className="size-4" aria-hidden />
            Some sources were replaced by a newer version of the document.
          </span>
          {onRetry && (
            <button onClick={onRetry} className="font-medium underline-offset-2 hover:underline">
              Ask again
            </button>
          )}
        </div>
      )}

      {shown.length > 0 && <SourcesList citations={shown} onCite={onCite} activeN={activeN} />}

      {(status === 'answered' || status === 'unverified' || status === 'info') && content && (
        <CopyButton text={content} />
      )}
    </div>
  );
}

function SourcesList({
  citations,
  onCite,
  activeN,
}: {
  citations: CitationDTO[];
  onCite: (n: number) => void;
  activeN?: number | null;
}) {
  return (
    <div className="mt-4">
      <p className="mb-2 text-xs font-medium text-stone-500">Sources</p>
      <ul className="flex flex-wrap gap-2">
        {citations.map((c) => {
          const pages = pagesLabel(c.pageStart, c.pageEnd);
          return (
            <li key={c.n} className="max-w-full">
              <button
                onClick={() => onCite(c.n)}
                className={cn(
                  'flex max-w-full items-center gap-2 rounded-lg border bg-white py-1.5 pl-1.5 pr-2.5 text-left text-xs transition-colors',
                  activeN === c.n
                    ? 'border-accent-300 ring-2 ring-accent-100'
                    : 'border-stone-200 hover:border-stone-300 hover:bg-stone-50',
                )}
              >
                <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-md bg-accent-50 px-1 text-[11px] font-semibold text-accent-700 ring-1 ring-accent-200">
                  {c.n}
                </span>
                <span className="truncate font-medium text-stone-800">{c.documentTitle}</span>
                {pages && <span className="shrink-0 text-stone-500">{pages}</span>}
                {c.superseded && (
                  <span className="shrink-0 rounded bg-amber-50 px-1 py-px font-medium text-amber-700 ring-1 ring-amber-200">
                    old v{c.versionNumber}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="mt-3 flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-stone-500 hover:bg-stone-100 hover:text-stone-800"
      aria-label="Copy answer"
    >
      {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}
