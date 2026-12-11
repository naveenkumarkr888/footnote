'use client';

import Link from 'next/link';
import { ExternalLink, FileText, History, X } from 'lucide-react';
import type { CitationDTO } from '@footnote/shared';
import { pagesLabel } from '@/lib/citations';
import { useDocuments } from '@/lib/queries';
import { CitationChip, Markdown } from './markdown';

interface SourcePanelProps {
  citations: CitationDTO[];
  active: number;
  onSelect: (n: number) => void;
  onClose: () => void;
}

/** The exact passage behind a citation, with where it came from. */
export function SourcePanel({ citations, active, onSelect, onClose }: SourcePanelProps) {
  const documents = useDocuments();
  const source = citations.find((c) => c.n === active) ?? citations[0];
  if (!source) return null;
  const doc = documents.data?.find((d) => d.id === source.documentId);
  const pages = pagesLabel(source.pageStart, source.pageEnd);
  const canOpenPage = doc?.fileType === 'pdf' && !source.superseded && source.pageStart !== null;

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-stone-200 px-4">
        <h2 className="text-sm font-semibold text-stone-900">Source {source.n}</h2>
        <button
          onClick={onClose}
          className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800"
          aria-label="Close source"
        >
          <X className="size-4.5" />
        </button>
      </div>

      {citations.length > 1 && (
        <div className="flex flex-wrap gap-1 border-b border-stone-100 px-4 py-2.5">
          {citations.map((c) => (
            <CitationChip
              key={c.n}
              n={c.n}
              active={c.n === source.n}
              onClick={() => onSelect(c.n)}
              label={c.documentTitle}
            />
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="flex items-start gap-2.5">
          <FileText className="mt-1 size-4 shrink-0 text-stone-400" aria-hidden />
          <div className="min-w-0">
            <Link
              href={`/documents/${source.documentId}`}
              className="break-words font-serif text-lg font-semibold leading-snug text-stone-900 hover:underline"
            >
              {source.documentTitle}
            </Link>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-stone-500">
              <span>Version {source.versionNumber}</span>
              {source.superseded ? (
                <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800 ring-1 ring-amber-200">
                  Replaced
                </span>
              ) : (
                <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700 ring-1 ring-emerald-200">
                  Current
                </span>
              )}
              {pages && (
                <>
                  <span aria-hidden>&middot;</span>
                  <span>{pages}</span>
                </>
              )}
            </div>
            {source.headingPath && <p className="mt-1.5 text-xs text-stone-500">{source.headingPath}</p>}
          </div>
        </div>

        {source.superseded && (
          <p className="mt-4 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
            <History className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            This passage is from an older version of the document. New answers only use the current version.
          </p>
        )}

        <div className="mt-4 rounded-xl border border-stone-200 bg-stone-50/60 px-4 py-3.5">
          <Markdown text={source.text} className="text-sm leading-6 text-stone-700" />
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {canOpenPage && (
            <a
              href={`/api/documents/${source.documentId}/file#page=${source.pageStart}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2.5 text-[13px] font-medium text-stone-800 hover:bg-stone-50"
            >
              <ExternalLink className="size-3.5" aria-hidden />
              Open page {source.pageStart}
            </a>
          )}
          <Link
            href={`/documents/${source.documentId}`}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-stone-600 hover:bg-stone-100 hover:text-stone-900"
          >
            Document details
          </Link>
        </div>
      </div>
    </div>
  );
}
