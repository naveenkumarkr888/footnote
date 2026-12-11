'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Files, Search } from 'lucide-react';
import type { DocumentDTO } from '@footnote/shared';
import { cn } from '@/lib/cn';

interface ScopePickerProps {
  /** null = all documents. */
  value: string[] | null;
  onChange: (value: string[] | null) => void;
  documents: DocumentDTO[];
  disabled?: boolean;
  /** Open the menu upwards (for a composer at the bottom of the screen). */
  placement?: 'up' | 'down';
}

export function scopeLabel(value: string[] | null, documents: DocumentDTO[]): string {
  if (value === null) return 'All documents';
  if (value.length === 0) return 'No documents';
  if (value.length === 1) return documents.find((d) => d.id === value[0])?.title ?? '1 document';
  return `${value.length} documents`;
}

/** Choose which documents a chat searches. */
export function ScopePicker({ value, onChange, documents, disabled, placement = 'up' }: ScopePickerProps) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? documents.filter((d) => d.title.toLowerCase().includes(q)) : documents;
  }, [documents, filter]);

  const selected = new Set(value ?? []);
  const toggle = (id: string) => {
    const next = new Set(value ?? []);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    // Everything selected is the same as "all documents", which also covers future uploads.
    onChange(next.size === 0 || next.size === documents.length ? null : [...next]);
  };

  return (
    <div ref={root} className="relative inline-block max-w-full">
      <button
        type="button"
        disabled={disabled || documents.length === 0}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] font-medium text-stone-600 hover:bg-stone-100 hover:text-stone-900 disabled:pointer-events-none disabled:opacity-60"
      >
        <Files className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{scopeLabel(value, documents)}</span>
        <ChevronDown className="size-3.5 shrink-0" aria-hidden />
      </button>

      {open && (
        <div
          className={cn(
            'absolute left-0 z-30 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-stone-200 bg-white shadow-xl shadow-stone-900/10',
            placement === 'up' ? 'bottom-full mb-2' : 'top-full mt-2',
          )}
        >
          <div className="border-b border-stone-100 px-3.5 py-2.5">
            <p className="text-xs font-medium text-stone-500">Answer from</p>
          </div>
          {documents.length > 8 && (
            <div className="flex items-center gap-2 border-b border-stone-100 px-3.5 py-2">
              <Search className="size-4 text-stone-400" aria-hidden />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter documents"
                className="w-full bg-transparent text-sm outline-none placeholder:text-stone-400"
                autoFocus
              />
            </div>
          )}
          <ul role="listbox" aria-multiselectable className="max-h-72 overflow-y-auto py-1">
            <li>
              <button
                type="button"
                role="option"
                aria-selected={value === null}
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
                className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm hover:bg-stone-50"
              >
                <CheckBox checked={value === null} />
                <span className="font-medium">All documents</span>
              </button>
            </li>
            {visible.map((doc) => (
              <li key={doc.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={selected.has(doc.id)}
                  onClick={() => toggle(doc.id)}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm hover:bg-stone-50"
                >
                  <CheckBox checked={selected.has(doc.id)} />
                  <span className="min-w-0 flex-1 truncate" title={doc.title}>
                    {doc.title}
                  </span>
                  {!doc.currentVersion && <span className="shrink-0 text-xs text-stone-400">processing</span>}
                </button>
              </li>
            ))}
            {visible.length === 0 && <li className="px-3.5 py-3 text-sm text-stone-500">No matching documents.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

function CheckBox({ checked }: { checked: boolean }) {
  return (
    <span
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded border',
        checked ? 'border-stone-900 bg-stone-900 text-white' : 'border-stone-300 bg-white',
      )}
      aria-hidden
    >
      {checked && <Check className="size-3" strokeWidth={3} />}
    </span>
  );
}
