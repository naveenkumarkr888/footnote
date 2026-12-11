'use client';

import { useState, type ReactNode } from 'react';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '@/lib/api';
import { ToastProvider } from './ui/toast';
import { hardNavigate } from '@/lib/navigation';

function redirectToLogin() {
  const { pathname, search } = window.location;
  if (pathname === '/login' || pathname === '/signup') return;
  hardNavigate(`/login?next=${encodeURIComponent(pathname + search)}`);
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        queryCache: new QueryCache({
          onError: (err) => {
            if (err instanceof ApiError && err.status === 401) redirectToLogin();
          },
        }),
        defaultOptions: {
          queries: {
            staleTime: 5_000,
            // Client errors (404, 401...) won't fix themselves; retry only network and server errors.
            retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}
