'use client';

import Link from 'next/link';
import { useState } from 'react';
import { FileUp, MessageSquare, Trash2 } from 'lucide-react';
import type { DocumentDTO, UsageDTO } from '@footnote/shared';
import { useDocuments, useMe } from '@/lib/queries';
import { formatBytes, formatRelative, plural } from '@/lib/format';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { Button } from '../ui/button';
import { DeleteDocumentDialog, FileIcon, StatusBadge } from './parts';
import { UploadButton } from './upload-button';
import { useFileDrop, useUploads } from './uploads';

export function DocumentList() {
  const documents = useDocuments();
  const me = useMe();
  const { addFiles } = useUploads();
  const { over, props } = useFileDrop(addFiles);
  const [toDelete, setToDelete] = useState<DocumentDTO | null>(null);
  const docs = documents.data ?? [];

  return (
    <div {...props} className="relative h-full">
      {over && (
        <div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent-500 bg-accent-50/85">
          <p className="flex items-center gap-2 font-medium text-accent-700">
            <FileUp className="size-5" aria-hidden />
            Drop to upload
          </p>
        </div>
      )}

      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-10">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="font-serif text-3xl font-semibold tracking-tight text-stone-900">Documents</h1>
              <p className="mt-1.5 text-sm text-stone-600">
                Only you can see what you upload. Drop files anywhere on this page to add them.
              </p>
            </div>
            <UploadButton>Upload</UploadButton>
          </div>

          {me.data && <UsageMeter usage={me.data.usage} className="mt-6" />}

          <div className="mt-6">
            {documents.isPending ? (
              <div className="space-y-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-[72px] animate-pulse rounded-xl bg-stone-200/50" />
                ))}
              </div>
            ) : documents.isError ? (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                {errorMessage(documents.error)}{' '}
                <button className="font-medium underline" onClick={() => void documents.refetch()}>
                  Try again
                </button>
              </div>
            ) : docs.length === 0 ? (
              <div className="rounded-2xl border-2 border-dashed border-stone-300 bg-white/60 px-6 py-16 text-center">
                <FileUp className="mx-auto size-8 text-stone-400" aria-hidden />
                <p className="mt-4 font-medium text-stone-900">No documents yet</p>
                <p className="mt-1.5 text-sm text-stone-500">
                  Upload PDFs, Word files, text, Markdown or CSV to start asking questions.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-stone-200 overflow-hidden rounded-xl border border-stone-200 bg-white">
                {docs.map((doc) => (
                  <DocumentRow key={doc.id} doc={doc} onDelete={() => setToDelete(doc)} />
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      <DeleteDocumentDialog doc={toDelete} onClose={() => setToDelete(null)} />
    </div>
  );
}

function DocumentRow({ doc, onDelete }: { doc: DocumentDTO; onDelete: () => void }) {
  const version = doc.currentVersion ?? doc.latestVersion;
  const meta = [
    `v${version.versionNumber}`,
    version.pageCount ? plural(version.pageCount, 'page') : null,
    formatBytes(version.sizeBytes),
    `updated ${formatRelative(doc.updatedAt)}`,
  ].filter(Boolean);

  return (
    <li className="group relative flex items-center gap-4 px-4 py-3.5 hover:bg-stone-50">
      <FileIcon type={doc.fileType} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <Link
            href={`/documents/${doc.id}`}
            className="truncate font-medium text-stone-900 after:absolute after:inset-0"
            title={doc.title}
          >
            {doc.title}
          </Link>
          <StatusBadge doc={doc} />
        </div>
        <p className="mt-0.5 truncate text-[13px] text-stone-500">{meta.join(' · ')}</p>
      </div>
      <div className="relative z-10 flex shrink-0 items-center gap-1">
        {doc.currentVersion && (
          <Link
            href={`/chat?doc=${doc.id}`}
            className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-stone-600 hover:bg-stone-200/60 hover:text-stone-900"
            title="Ask about this document"
          >
            <MessageSquare className="size-4" aria-hidden />
            <span className="hidden sm:inline">Ask</span>
          </Link>
        )}
        <Button variant="ghost" size="sm" onClick={onDelete} aria-label={`Delete ${doc.title}`} title="Delete">
          <Trash2 className="size-4" />
        </Button>
      </div>
    </li>
  );
}

function UsageMeter({ usage, className }: { usage: UsageDTO; className?: string }) {
  const items = [
    {
      label: 'Documents',
      value: `${usage.documentCount} of ${usage.limits.maxDocuments}`,
      fraction: usage.documentCount / usage.limits.maxDocuments,
    },
    {
      label: 'Storage',
      value: `${formatBytes(usage.storageBytes)} of ${formatBytes(usage.limits.maxStorageBytes)}`,
      fraction: usage.storageBytes / usage.limits.maxStorageBytes,
    },
  ];
  return (
    <div className={cn('grid gap-3 sm:grid-cols-2', className)}>
      {items.map((item) => (
        <div key={item.label} className="rounded-xl border border-stone-200 bg-white px-4 py-3">
          <div className="flex items-baseline justify-between text-sm">
            <span className="font-medium text-stone-700">{item.label}</span>
            <span className="tabular-nums text-stone-500">{item.value}</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-stone-100">
            <div
              className={cn('h-full rounded-full', item.fraction > 0.9 ? 'bg-amber-500' : 'bg-stone-800')}
              style={{ width: `${Math.min(100, Math.max(item.fraction > 0 ? 2 : 0, item.fraction * 100))}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
