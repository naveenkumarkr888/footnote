'use client';

import type { ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { documentDisplayStatus, type DocumentDTO, type FileType } from '@footnote/shared';
import { api, errorMessage } from '@/lib/api';
import { keys } from '@/lib/queries';
import { plural } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Spinner } from '../ui/spinner';
import { useToast } from '../ui/toast';

type Tone = 'green' | 'accent' | 'amber' | 'red' | 'stone';

const tones: Record<Tone, string> = {
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  accent: 'bg-accent-50 text-accent-700 ring-accent-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  red: 'bg-red-50 text-red-700 ring-red-200',
  stone: 'bg-stone-100 text-stone-600 ring-stone-200',
};

export function Badge({
  tone,
  children,
  spinner,
  title,
}: {
  tone: Tone;
  children: ReactNode;
  spinner?: boolean;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium ring-1',
        tones[tone],
      )}
    >
      {spinner && <Spinner className="size-3" />}
      {children}
    </span>
  );
}

export function StatusBadge({ doc }: { doc: DocumentDTO }) {
  const status = documentDisplayStatus(doc);
  switch (status.kind) {
    case 'ready':
      return <Badge tone="green">Ready</Badge>;
    case 'processing':
      return (
        <Badge tone="accent" spinner>
          {doc.latestVersion.status === 'queued' ? 'Queued' : `Processing ${status.progress}%`}
        </Badge>
      );
    case 'updating':
      return (
        <Badge tone="accent" spinner>
          Updating to v{status.nextVersion} &middot; {status.progress}%
        </Badge>
      );
    case 'update_failed':
      return (
        <Badge tone="amber" title={status.error ?? undefined}>
          v{status.failedVersion} failed
        </Badge>
      );
    case 'failed':
      return (
        <Badge tone="red" title={status.error ?? undefined}>
          Failed
        </Badge>
      );
  }
}

export function FileIcon({ type, className }: { type: FileType; className?: string }) {
  const Icon = type === 'csv' ? FileSpreadsheet : FileText;
  const color =
    type === 'pdf'
      ? 'text-red-500'
      : type === 'docx'
        ? 'text-blue-600'
        : type === 'csv'
          ? 'text-emerald-600'
          : 'text-stone-500';
  return <Icon className={cn('size-5 shrink-0', color, className)} aria-hidden />;
}

/** Confirm, then permanently delete a document, its versions and the answers built from it. */
export function DeleteDocumentDialog({
  doc,
  onClose,
  onDeleted,
}: {
  doc: DocumentDTO | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: (target: DocumentDTO) => api(`/documents/${target.id}`, { method: 'DELETE' }),
    onSuccess: (_data, target) => {
      client.setQueryData<DocumentDTO[]>(keys.documents, (all) => all?.filter((d) => d.id !== target.id));
      client.removeQueries({ queryKey: keys.document(target.id) });
      // Answers that cited it were erased and chat scopes may have changed.
      void client.invalidateQueries({ queryKey: keys.conversations });
      void client.invalidateQueries({ queryKey: keys.me });
      toast.success(`Deleted "${target.title}".`);
      onClose();
      onDeleted?.();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const versions = doc?.latestVersion.versionNumber ?? 1;

  return (
    <Dialog
      open={doc !== null}
      onClose={() => !remove.isPending && onClose()}
      title="Delete this document?"
      description={
        doc && (
          <>
            <span className="font-medium text-stone-800">{doc.title}</span>
            {versions > 1 ? ` and all ${plural(versions, 'version')}` : ''} will be permanently deleted, along with
            everything extracted from it. Answers that cited it are erased from your chats. This can&apos;t be undone.
          </>
        )
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={remove.isPending}>
            Cancel
          </Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => doc && remove.mutate(doc)}>
            Delete permanently
          </Button>
        </>
      }
    />
  );
}
