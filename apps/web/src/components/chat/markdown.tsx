'use client';

import { memo, useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { citationNumber } from '@/lib/citations';
import { cn } from '@/lib/cn';

interface MarkdownProps {
  text: string;
  className?: string;
  /** Called when a citation chip is clicked. Without it, [n](#cite-n) links render as plain text. */
  onCite?: (n: number) => void;
  /** Tooltip for a citation chip, e.g. "Employee handbook, p. 4". */
  citeLabel?: (n: number) => string | undefined;
}

/**
 * Renders model output and document passages. Both are untrusted, so raw
 * HTML is dropped, images are not loaded and links are shown as plain text:
 * a document can't smuggle a tracking pixel or a phishing link into an answer.
 */
export const Markdown = memo(function Markdown({ text, className, onCite, citeLabel }: MarkdownProps) {
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => {
        const n = citationNumber(href);
        if (n === null || !onCite) return <span>{children}</span>;
        return <CitationChip n={n} onClick={() => onCite(n)} label={citeLabel?.(n)} />;
      },
      img: () => null,
    }),
    [onCite, citeLabel],
  );
  return (
    <div className={cn('prose-answer', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

export function CitationChip({
  n,
  onClick,
  label,
  active,
}: {
  n: number;
  onClick?: () => void;
  label?: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label ? `Source ${n}: ${label}` : `Source ${n}`}
      className={cn(
        'mx-0.5 inline-flex h-[18px] min-w-[18px] -translate-y-px items-center justify-center rounded-md px-1 align-middle text-[11px] font-semibold tabular-nums ring-1 transition-colors',
        active
          ? 'bg-accent-600 text-white ring-accent-600'
          : 'bg-accent-50 text-accent-700 ring-accent-200 hover:bg-accent-100',
      )}
    >
      {n}
    </button>
  );
}
