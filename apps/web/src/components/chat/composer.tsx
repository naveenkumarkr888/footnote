'use client';

import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import { QUESTION_MAX_LENGTH } from '@footnote/shared';
import { cn } from '@/lib/cn';

export interface ComposerHandle {
  focus(): void;
  setValue(value: string): void;
}

interface ComposerProps {
  onSend: (question: string) => void;
  onStop?: () => void;
  /** An answer is being generated: show the stop button. */
  busy?: boolean;
  disabled?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  /** Extra controls shown in the bottom bar, e.g. the scope picker. */
  footer?: ReactNode;
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  {
    onSend,
    onStop,
    busy = false,
    disabled = false,
    placeholder = 'Ask a question about your documents',
    autoFocus,
    footer,
  },
  ref,
) {
  const [value, setValue] = useState('');
  const textarea = useRef<HTMLTextAreaElement>(null);

  useImperativeHandle(ref, () => ({
    focus: () => textarea.current?.focus(),
    setValue: (v: string) => {
      setValue(v);
      requestAnimationFrame(() => textarea.current?.focus());
    },
  }));

  // Grow with the text, up to a limit.
  useLayoutEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [value]);

  const trimmed = value.trim();
  const tooLong = value.length > QUESTION_MAX_LENGTH;
  const canSend = trimmed.length > 0 && !tooLong && !busy && !disabled;

  const send = () => {
    if (!canSend) return;
    onSend(trimmed);
    setValue('');
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      className="rounded-2xl border border-stone-300 bg-white shadow-sm shadow-stone-900/5 transition focus-within:border-stone-400 focus-within:shadow-md"
    >
      <label htmlFor="question" className="sr-only">
        Question
      </label>
      <textarea
        id="question"
        ref={textarea}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
        rows={1}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={disabled}
        className="block max-h-[220px] w-full resize-none bg-transparent px-4 pt-3.5 text-[15px] leading-6 text-stone-900 outline-none placeholder:text-stone-400 disabled:cursor-not-allowed"
      />
      <div className="flex items-center gap-2 px-2.5 pb-2.5 pt-1.5">
        <div className="min-w-0 flex-1">{footer}</div>
        {value.length > QUESTION_MAX_LENGTH - 500 && (
          <span className={cn('text-xs tabular-nums', tooLong ? 'text-red-600' : 'text-stone-400')}>
            {value.length}/{QUESTION_MAX_LENGTH}
          </span>
        )}
        {busy ? (
          <button
            type="button"
            onClick={onStop}
            className="flex size-9 items-center justify-center rounded-xl bg-stone-900 text-white hover:bg-stone-700"
            aria-label="Stop generating"
            title="Stop generating"
          >
            <Square className="size-3.5 fill-current" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!canSend}
            className="flex size-9 items-center justify-center rounded-xl bg-stone-900 text-white transition-colors hover:bg-stone-700 disabled:bg-stone-200 disabled:text-stone-400"
            aria-label="Send question"
            title="Send (Enter)"
          >
            <ArrowUp className="size-4.5" />
          </button>
        )}
      </div>
    </form>
  );
});
