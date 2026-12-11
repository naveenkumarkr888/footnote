'use client';

import { useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { FileUp, Loader2 } from 'lucide-react';
import { useDocuments, useMe } from '@/lib/queries';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useFileDrop, useUploads } from '../documents/uploads';
import { UploadButton } from '../documents/upload-button';
import { Composer, type ComposerHandle } from './composer';
import { ScopePicker } from './scope-picker';
import { suggestedQuestions, useStartChat } from './use-start-chat';

export function NewChat() {
  const params = useSearchParams();
  const documents = useDocuments();
  const { start, pending } = useStartChat();
  const composer = useRef<ComposerHandle>(null);
  const docs = documents.data ?? [];

  // /chat?doc=<id> starts a chat about one document, until the user picks something else.
  const docParam = params.get('doc');
  const [chosenScope, setScope] = useState<string[] | null | undefined>(undefined);
  const scope =
    chosenScope !== undefined ? chosenScope : docParam && docs.some((d) => d.id === docParam) ? [docParam] : null;

  const send = async (question: string) => {
    if (!(await start(question, scope))) composer.current?.setValue(question);
  };

  const ready = docs.filter((d) => d.currentVersion);
  const processing = docs.length - ready.length;
  const suggestions = suggestedQuestions(docs, scope);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center px-4 py-12 sm:px-6">
        <h1 className="text-center font-serif text-3xl font-semibold tracking-tight text-stone-900 sm:text-4xl">
          What do you want to know?
        </h1>
        <p className="mt-3 text-center text-[15px] text-stone-600">
          Answers come only from your documents, and every claim links to its source.
        </p>

        {documents.isPending ? (
          <div className="mt-10 h-28 animate-pulse rounded-2xl bg-stone-200/50" />
        ) : docs.length === 0 ? (
          <EmptyLibrary />
        ) : (
          <>
            <div className="mt-8">
              <Composer
                ref={composer}
                onSend={(q) => void send(q)}
                disabled={pending}
                autoFocus
                footer={<ScopePicker value={scope} onChange={setScope} documents={docs} />}
              />
            </div>

            {ready.length === 0 && processing > 0 && (
              <p className="mt-4 flex items-center justify-center gap-2 text-sm text-stone-500">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Your {processing === 1 ? 'document is' : 'documents are'} still being processed. You can ask as soon as{' '}
                {processing === 1 ? 'it is' : 'they are'} ready.
              </p>
            )}

            {suggestions.length > 0 && (
              <div className="mt-6">
                <p className="mb-2.5 text-center text-xs font-medium text-stone-500">Try asking</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {suggestions.map((q) => (
                    <button
                      key={q}
                      onClick={() => void send(q)}
                      disabled={pending}
                      className="rounded-xl border border-stone-200 bg-white px-3.5 py-2.5 text-left text-sm leading-5 text-stone-700 transition-colors hover:border-stone-300 hover:bg-stone-50 disabled:opacity-60"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function EmptyLibrary() {
  const { addFiles } = useUploads();
  const me = useMe();
  const { over, props } = useFileDrop(addFiles);
  const limits = me.data?.usage.limits;

  return (
    <div
      {...props}
      className={cn(
        'mt-10 rounded-2xl border-2 border-dashed px-6 py-12 text-center transition-colors',
        over ? 'border-accent-500 bg-accent-50/60' : 'border-stone-300 bg-white/60',
      )}
    >
      <FileUp className="mx-auto size-8 text-stone-400" aria-hidden />
      <p className="mt-4 font-medium text-stone-900">Upload a document to get started</p>
      <p className="mt-1.5 text-sm text-stone-500">
        PDF, Word, text, Markdown or CSV{limits ? `, up to ${formatBytes(limits.maxUploadBytes)}` : ''}. Drop files here
        or choose them.
      </p>
      <UploadButton className="mt-5">Choose files</UploadButton>
    </div>
  );
}
