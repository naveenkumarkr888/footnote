'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  CircleAlert,
  Download,
  ExternalLink,
  FileQuestion,
  Loader2,
  MessageSquare,
  Pencil,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  documentDisplayStatus,
  FILE_TYPE_LABELS,
  type DocumentDetailDTO,
  type DocumentDTO,
  type DocumentVersionDTO,
} from '@footnote/shared';
import { ApiError, api, errorMessage } from '@/lib/api';
import { keys, useDocument } from '@/lib/queries';
import { formatBytes, formatDate, formatRelative, plural } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Button } from '../ui/button';
import { Spinner } from '../ui/spinner';
import { useToast } from '../ui/toast';
import { useStartChat } from '../chat/use-start-chat';
import { Badge, DeleteDocumentDialog, FileIcon } from './parts';
import { UploadButton } from './upload-button';

/** Keep the list and the detail view in step after a change to one document. */
function useSyncDocument() {
  const client = useQueryClient();
  return (doc: DocumentDTO) => {
    client.setQueryData<DocumentDTO[]>(keys.documents, (all) => all?.map((d) => (d.id === doc.id ? doc : d)));
    void client.invalidateQueries({ queryKey: keys.document(doc.id) });
  };
}

export function DocumentDetail({ id }: { id: string }) {
  const query = useDocument(id);
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);

  if (query.isPending) {
    return (
      <div className="flex h-full items-center justify-center text-stone-400">
        <Spinner className="size-5" />
      </div>
    );
  }
  if (query.isError) {
    const missing = query.error instanceof ApiError && query.error.status >= 400 && query.error.status < 500;
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <FileQuestion className="size-8 text-stone-300" aria-hidden />
        <h1 className="mt-4 font-serif text-xl font-semibold">
          {missing ? 'Document not found' : "Couldn't load this document"}
        </h1>
        <p className="mt-2 text-sm text-stone-600">
          {missing ? 'It may have been deleted.' : errorMessage(query.error)}
        </p>
        <Link
          href="/documents"
          className="mt-5 rounded-lg bg-stone-900 px-3 py-2 text-sm font-medium text-white hover:bg-stone-800"
        >
          Back to documents
        </Link>
      </div>
    );
  }

  const doc = query.data;
  const current = doc.currentVersion;
  const shown = current ?? doc.latestVersion;
  const meta = [
    FILE_TYPE_LABELS[doc.fileType],
    current ? `version ${current.versionNumber}` : null,
    shown.pageCount ? plural(shown.pageCount, 'page') : null,
    formatBytes(shown.sizeBytes),
    `added ${formatDate(doc.createdAt)}`,
  ].filter(Boolean);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:py-10">
        <Link
          href="/documents"
          className="inline-flex items-center gap-1.5 text-sm text-stone-500 hover:text-stone-900"
        >
          <ArrowLeft className="size-4" aria-hidden />
          Documents
        </Link>

        <div className="mt-5 flex items-start gap-3">
          <FileIcon type={doc.fileType} className="mt-2 size-6" />
          <div className="min-w-0 flex-1">
            <EditableTitle doc={doc} />
            <p className="mt-1.5 text-sm text-stone-500">{meta.join(' · ')}</p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          {current && (
            <Link
              href={`/chat?doc=${doc.id}`}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-stone-900 px-4 text-sm font-medium text-white hover:bg-stone-800"
            >
              <MessageSquare className="size-4" aria-hidden />
              Ask about this document
            </Link>
          )}
          {current && (
            <a
              href={`/api/documents/${doc.id}/file`}
              target={doc.fileType === 'pdf' ? '_blank' : undefined}
              rel="noopener noreferrer"
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-stone-300 bg-white px-4 text-sm font-medium text-stone-800 hover:bg-stone-50"
            >
              {doc.fileType === 'pdf' ? (
                <ExternalLink className="size-4" aria-hidden />
              ) : (
                <Download className="size-4" aria-hidden />
              )}
              {doc.fileType === 'pdf' ? 'Open' : 'Download'}
            </a>
          )}
          <UploadButton documentId={doc.id} variant="secondary">
            Upload new version
          </UploadButton>
          <Button
            variant="ghost"
            onClick={() => setDeleting(true)}
            className="text-red-600 hover:bg-red-50 hover:text-red-700"
          >
            <Trash2 className="size-4" aria-hidden />
            Delete
          </Button>
        </div>

        <StatusPanel doc={doc} />

        {current && current.warnings.length > 0 && (
          <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p className="flex items-center gap-2 font-medium">
              <AlertTriangle className="size-4" aria-hidden />
              Some content may be missing from answers
            </p>
            <ul className="mt-1.5 list-disc space-y-1 pl-10">
              {current.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        )}

        {current && <Overview doc={doc} />}

        <Versions doc={doc} />
      </div>

      <DeleteDocumentDialog
        doc={deleting ? doc : null}
        onClose={() => setDeleting(false)}
        onDeleted={() => router.push('/documents')}
      />
    </div>
  );
}

function EditableTitle({ doc }: { doc: DocumentDTO }) {
  const sync = useSyncDocument();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(doc.title);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  const rename = useMutation({
    mutationFn: (title: string) =>
      api<{ document: DocumentDTO }>(`/documents/${doc.id}`, { method: 'PATCH', json: { title } }),
    onSuccess: ({ document }) => {
      sync(document);
      setEditing(false);
    },
    onError: (err) => setError(err instanceof ApiError ? (err.fields.title ?? err.message) : errorMessage(err)),
  });

  const save = () => {
    const title = value.trim();
    if (!title || title === doc.title) {
      setEditing(false);
      setError(null);
      return;
    }
    rename.mutate(title);
  };

  if (!editing) {
    return (
      <h1 className="group flex items-start gap-2 font-serif text-2xl font-semibold leading-tight tracking-tight text-stone-900 sm:text-3xl">
        <span className="min-w-0 break-words">{doc.title}</span>
        <button
          onClick={() => {
            setValue(doc.title);
            setError(null);
            setEditing(true);
          }}
          className="mt-1 shrink-0 rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
          aria-label="Rename document"
          title="Rename"
        >
          <Pencil className="size-4" />
        </button>
      </h1>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label htmlFor="doc-title" className="sr-only">
        Document title
      </label>
      <div className="flex items-center gap-2">
        <input
          id="doc-title"
          ref={input}
          value={value}
          maxLength={200}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setEditing(false);
              setError(null);
            }
          }}
          aria-invalid={Boolean(error)}
          className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-3 py-1.5 font-serif text-2xl font-semibold tracking-tight outline-none focus:border-accent-500 focus:ring-4 focus:ring-accent-100"
        />
        <Button type="submit" size="sm" loading={rename.isPending}>
          Save
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setEditing(false);
            setError(null);
          }}
        >
          Cancel
        </Button>
      </div>
      {error && <p className="mt-1.5 text-sm text-red-600">{error}</p>}
    </form>
  );
}

function StatusPanel({ doc }: { doc: DocumentDetailDTO }) {
  const sync = useSyncDocument();
  const toast = useToast();
  const status = documentDisplayStatus(doc);
  const retry = useMutation({
    mutationFn: () => api<{ document: DocumentDTO }>(`/documents/${doc.id}/retry`, { method: 'POST' }),
    onSuccess: ({ document }) => sync(document),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const current = doc.currentVersion;

  if (status.kind === 'ready') return null;

  if (status.kind === 'processing' || status.kind === 'updating') {
    const queued = doc.latestVersion.status === 'queued';
    return (
      <div className="mt-6 rounded-xl border border-accent-200 bg-accent-50/60 px-4 py-3.5">
        <p className="flex items-center gap-2 text-sm font-medium text-accent-700">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          {status.kind === 'processing'
            ? queued
              ? 'Waiting to be processed'
              : 'Reading and indexing the document'
            : `Processing version ${status.nextVersion}`}
        </p>
        <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-accent-100">
          <div
            className="h-full rounded-full bg-accent-500 transition-[width] duration-500"
            style={{ width: `${Math.max(3, status.progress)}%` }}
          />
        </div>
        <p className="mt-2 text-xs text-accent-700/80">
          {status.kind === 'updating' && current
            ? `Answers keep using version ${current.versionNumber} until the new one is ready.`
            : 'This usually takes a few seconds. Long PDFs can take a minute or two.'}
        </p>
      </div>
    );
  }

  const failedVersion = status.kind === 'update_failed' ? status.failedVersion : doc.latestVersion.versionNumber;
  return (
    <div className="mt-6 rounded-xl border border-red-200 bg-red-50/60 px-4 py-3.5 text-sm">
      <p className="flex items-center gap-2 font-medium text-red-800">
        <CircleAlert className="size-4" aria-hidden />
        {status.kind === 'update_failed'
          ? `Version ${failedVersion} couldn't be processed`
          : "This document couldn't be processed"}
      </p>
      <p className="mt-1 text-red-800/90">
        {status.error ?? 'Something went wrong while reading the file.'}
        {status.kind === 'update_failed' && current ? ` Answers still use version ${current.versionNumber}.` : ''}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" loading={retry.isPending} onClick={() => retry.mutate()}>
          <RotateCcw className="size-3.5" aria-hidden />
          Try again
        </Button>
        <UploadButton documentId={doc.id} size="sm" variant="ghost">
          Upload a different file
        </UploadButton>
      </div>
    </div>
  );
}

function Overview({ doc }: { doc: DocumentDetailDTO }) {
  const { start, pending } = useStartChat();

  if (doc.summaryStatus === 'pending') {
    return (
      <section className="mt-6 rounded-2xl border border-stone-200 bg-white p-5">
        <p className="flex items-center gap-2 text-sm font-medium text-stone-500">
          <Sparkles className="size-4" aria-hidden />
          Writing an overview&hellip;
        </p>
        <div className="mt-4 space-y-2.5">
          {[95, 88, 60].map((w) => (
            <div key={w} className="h-3 animate-pulse rounded bg-stone-100" style={{ width: `${w}%` }} />
          ))}
        </div>
      </section>
    );
  }
  if (doc.summaryStatus === 'failed') {
    return (
      <p className="mt-6 rounded-xl border border-stone-200 bg-white px-4 py-3 text-sm text-stone-500">
        An overview couldn&apos;t be generated for this document. You can still ask questions about it.
      </p>
    );
  }
  const overview = doc.overview;
  if (!overview) return null;

  return (
    <section className="mt-6 rounded-2xl border border-stone-200 bg-white p-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-stone-900">Overview</h2>
        <Badge tone="stone">{overview.documentType}</Badge>
      </div>
      <p className="mt-3 text-[15px] leading-7 text-stone-700">{overview.summary}</p>
      {overview.keyPoints.length > 0 && (
        <ul className="mt-4 list-disc space-y-1.5 pl-5 text-sm leading-6 text-stone-700 marker:text-stone-400">
          {overview.keyPoints.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {overview.suggestedQuestions.length > 0 && (
        <div className="mt-5 border-t border-stone-100 pt-4">
          <p className="text-xs font-medium text-stone-500">Ask about it</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {overview.suggestedQuestions.map((q) => (
              <button
                key={q}
                disabled={pending}
                onClick={() => void start(q, [doc.id])}
                className="rounded-xl border border-stone-200 bg-stone-50/60 px-3 py-2 text-left text-sm text-stone-700 hover:border-stone-300 hover:bg-stone-100 disabled:opacity-60"
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      )}
      <p className="mt-4 text-xs text-stone-400">
        Generated from the document. Answers in chat always cite the exact passages.
      </p>
    </section>
  );
}

function versionBadge(v: DocumentVersionDTO, currentId: string | undefined) {
  if (v.id === currentId) return <Badge tone="green">Current</Badge>;
  switch (v.status) {
    case 'queued':
      return <Badge tone="accent">Queued</Badge>;
    case 'processing':
      return (
        <Badge tone="accent" spinner>
          Processing {v.progress}%
        </Badge>
      );
    case 'failed':
      return <Badge tone="red">Failed</Badge>;
    case 'superseded':
      return <Badge tone="stone">Replaced</Badge>;
    case 'ready':
      return <Badge tone="stone">Ready</Badge>;
  }
}

function Versions({ doc }: { doc: DocumentDetailDTO }) {
  const currentId = doc.currentVersion?.id;
  return (
    <section className="mt-8">
      <h2 className="text-sm font-semibold text-stone-900">Version history</h2>
      <p className="mt-1 text-sm text-stone-500">
        Answers only ever come from the current version. Older versions keep their details here, but their text is
        deleted when they are replaced.
      </p>
      <ol className="mt-4 space-y-2">
        {doc.versions.map((v) => (
          <li
            key={v.id}
            className={cn(
              'rounded-xl border bg-white px-4 py-3',
              v.id === currentId ? 'border-emerald-200' : 'border-stone-200',
            )}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="text-sm font-semibold tabular-nums text-stone-900">v{v.versionNumber}</span>
              {versionBadge(v, currentId)}
              <span className="min-w-0 truncate text-sm text-stone-700" title={v.filename}>
                {v.filename}
              </span>
            </div>
            <p className="mt-1 text-xs text-stone-500">
              {[
                formatBytes(v.sizeBytes),
                v.pageCount ? plural(v.pageCount, 'page') : null,
                v.chunkCount ? plural(v.chunkCount, 'passage') : null,
                `uploaded ${formatRelative(v.createdAt)}`,
                v.supersededAt ? `replaced ${formatRelative(v.supersededAt)}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {v.status === 'failed' && v.error && <p className="mt-1.5 text-xs text-red-700">{v.error}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
