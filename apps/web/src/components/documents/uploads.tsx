'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, FileUp, X } from 'lucide-react';
import {
  fileTypeFromName,
  type DocumentDTO,
  type DocumentExistsDetails,
  type UploadConflictMode,
} from '@footnote/shared';
import { ApiError, errorMessage } from '@/lib/api';
import { uploadFile } from '@/lib/upload';
import { keys, useMe } from '@/lib/queries';
import { formatBytes } from '@/lib/format';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { useToast } from '../ui/toast';

const CONCURRENCY = 3;

type UploadStatus = 'queued' | 'uploading' | 'conflict' | 'error';

interface UploadItem {
  id: string;
  file: File;
  /** Upload as a new version of this document. */
  documentId?: string;
  onConflict: UploadConflictMode;
  status: UploadStatus;
  progress: number;
  error?: string;
  conflict?: DocumentExistsDetails;
}

interface UploadsApi {
  /** Queue files for upload. Pass documentId to upload one file as a new version. */
  addFiles(files: File[], opts?: { documentId?: string }): void;
  items: UploadItem[];
}

const UploadsContext = createContext<UploadsApi | null>(null);

let counter = 0;

export function UploadsProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const [items, setItems] = useState<UploadItem[]>([]);
  const started = useRef(new Set<string>());
  const controllers = useRef(new Map<string, AbortController>());
  const maxBytes = me.data?.usage.limits.maxUploadBytes;

  const update = useCallback((id: string, change: Partial<UploadItem>) => {
    setItems((all) => all.map((i) => (i.id === id ? { ...i, ...change } : i)));
  }, []);
  const remove = useCallback((id: string) => {
    setItems((all) => all.filter((i) => i.id !== id));
    started.current.delete(id);
    controllers.current.get(id)?.abort();
    controllers.current.delete(id);
  }, []);

  const addFiles = useCallback(
    (files: File[], opts: { documentId?: string } = {}) => {
      const next: UploadItem[] = files.map((file) => {
        const item: UploadItem = {
          id: `u${++counter}`,
          file,
          documentId: opts.documentId,
          onConflict: 'ask',
          status: 'queued',
          progress: 0,
        };
        // Checked again on the server; failing early saves a pointless upload.
        if (!fileTypeFromName(file.name)) {
          return {
            ...item,
            status: 'error',
            error: 'Unsupported file type. Upload a PDF, Word, text, Markdown or CSV file.',
          };
        }
        if (maxBytes && file.size > maxBytes) {
          return { ...item, status: 'error', error: `Too large. Files can be up to ${formatBytes(maxBytes)}.` };
        }
        if (file.size === 0) return { ...item, status: 'error', error: 'This file is empty.' };
        return item;
      });
      setItems((all) => [...all, ...next]);
    },
    [maxBytes],
  );

  const run = useCallback(
    async (item: UploadItem) => {
      const controller = new AbortController();
      controllers.current.set(item.id, controller);
      update(item.id, { status: 'uploading', progress: 0, error: undefined });
      try {
        const doc: DocumentDTO = await uploadFile(item.file, {
          documentId: item.documentId,
          onConflict: item.documentId ? undefined : item.onConflict,
          onProgress: (fraction) => update(item.id, { progress: fraction }),
          signal: controller.signal,
        });
        controllers.current.delete(item.id);
        remove(item.id);
        client.setQueryData<DocumentDTO[]>(keys.documents, (all) =>
          all ? [doc, ...all.filter((d) => d.id !== doc.id)] : all,
        );
        void client.invalidateQueries({ queryKey: keys.documents });
        void client.invalidateQueries({ queryKey: keys.document(doc.id) });
        void client.invalidateQueries({ queryKey: keys.me });
        toast.success(
          doc.latestVersion.versionNumber > 1
            ? `Uploaded version ${doc.latestVersion.versionNumber} of "${doc.title}". It replaces the current version once processed.`
            : `Uploaded "${doc.title}". It will be ready to ask about in a moment.`,
        );
      } catch (err) {
        controllers.current.delete(item.id);
        if (err instanceof DOMException && err.name === 'AbortError') return; // cancelled; already removed
        if (err instanceof ApiError && err.code === 'DOCUMENT_EXISTS') {
          update(item.id, { status: 'conflict', conflict: err.body.details as DocumentExistsDetails });
          return;
        }
        if (err instanceof ApiError && err.code === 'DUPLICATE_FILE') {
          const title = typeof err.body.details?.title === 'string' ? err.body.details.title : null;
          remove(item.id);
          toast.info(title ? `"${item.file.name}" is already uploaded as "${title}".` : err.message);
          return;
        }
        update(item.id, { status: 'error', error: errorMessage(err) });
      }
    },
    [client, remove, toast, update],
  );

  // Start queued uploads, a few at a time.
  useEffect(() => {
    let slots = CONCURRENCY - items.filter((i) => i.status === 'uploading').length;
    for (const item of items) {
      if (slots <= 0) break;
      if (item.status !== 'queued' || started.current.has(item.id)) continue;
      started.current.add(item.id);
      slots--;
      void run(item);
    }
  }, [items, run]);

  const resolveConflict = (item: UploadItem, mode: UploadConflictMode | null) => {
    if (!mode) return remove(item.id);
    started.current.delete(item.id);
    update(item.id, { status: 'queued', onConflict: mode, conflict: undefined });
  };

  const api = useMemo<UploadsApi>(() => ({ addFiles, items }), [addFiles, items]);
  const conflict = items.find((i) => i.status === 'conflict');
  const visible = items.filter((i) => i.status !== 'conflict');

  return (
    <UploadsContext.Provider value={api}>
      {children}

      {visible.length > 0 && (
        <div className="fixed bottom-4 left-4 right-4 z-40 sm:right-auto sm:w-80 lg:left-[19rem]" aria-live="polite">
          <div className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-lg shadow-stone-900/5">
            <div className="flex items-center justify-between border-b border-stone-100 px-3.5 py-2 text-xs font-medium text-stone-500">
              <span>Uploads</span>
              {visible.every((i) => i.status === 'error') && (
                <button className="hover:text-stone-800" onClick={() => visible.forEach((i) => remove(i.id))}>
                  Clear
                </button>
              )}
            </div>
            <ul className="max-h-64 divide-y divide-stone-100 overflow-y-auto">
              {visible.map((item) => (
                <li key={item.id} className="flex items-start gap-3 px-3.5 py-2.5">
                  {item.status === 'error' ? (
                    <CircleAlert className="mt-0.5 size-4 shrink-0 text-red-600" aria-hidden />
                  ) : (
                    <FileUp className="mt-0.5 size-4 shrink-0 text-stone-400" aria-hidden />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-stone-800" title={item.file.name}>
                      {item.file.name}
                    </p>
                    {item.status === 'error' ? (
                      <p className="mt-0.5 text-xs text-red-600">{item.error}</p>
                    ) : (
                      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-stone-100">
                        <div
                          className="h-full rounded-full bg-accent-500 transition-[width]"
                          style={{ width: `${Math.round((item.status === 'queued' ? 0 : item.progress) * 100)}%` }}
                        />
                      </div>
                    )}
                  </div>
                  <button
                    onClick={() => remove(item.id)}
                    className="rounded p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                    aria-label={
                      item.status === 'error' ? `Dismiss ${item.file.name}` : `Cancel upload of ${item.file.name}`
                    }
                  >
                    <X className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <Dialog
        open={conflict !== undefined}
        onClose={() => conflict && resolveConflict(conflict, null)}
        title="A document with this name exists"
        description={
          conflict && (
            <>
              You already have <span className="font-medium text-stone-800">{conflict.conflict?.title}</span>. Upload{' '}
              <span className="font-medium text-stone-800">{conflict.file.name}</span> as its new version, or keep both
              as separate documents? A new version replaces the old one in answers as soon as it has been processed.
            </>
          )
        }
        footer={
          conflict && (
            <>
              <Button variant="ghost" onClick={() => resolveConflict(conflict, null)}>
                Cancel
              </Button>
              <Button variant="secondary" onClick={() => resolveConflict(conflict, 'keep_both')}>
                Keep both
              </Button>
              <Button onClick={() => resolveConflict(conflict, 'new_version')}>Upload as new version</Button>
            </>
          )
        }
      />
    </UploadsContext.Provider>
  );
}

export function useUploads(): UploadsApi {
  const ctx = useContext(UploadsContext);
  if (!ctx) throw new Error('useUploads must be used inside UploadsProvider');
  return ctx;
}

/** Drag-and-drop handlers for any element. `over` is true while files are dragged over it. */
export function useFileDrop(onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  const props = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current++;
      setOver(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      const files = [...e.dataTransfer.files];
      if (files.length > 0) onFiles(files);
    },
  };
  return { over, props };
}
