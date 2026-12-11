'use client';

import { useEffect } from 'react';
import { CircleAlert } from 'lucide-react';

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex h-full flex-col items-center justify-center px-6 text-center">
      <CircleAlert className="size-8 text-red-400" aria-hidden />
      <h1 className="mt-4 font-serif text-xl font-semibold">Something went wrong</h1>
      <p className="mt-2 max-w-sm text-sm text-stone-600">
        This page hit an unexpected error. Your documents and chats are safe.
      </p>
      <button
        onClick={reset}
        className="mt-5 rounded-lg bg-stone-900 px-3 py-2 text-sm font-medium text-white hover:bg-stone-800"
      >
        Try again
      </button>
    </div>
  );
}
