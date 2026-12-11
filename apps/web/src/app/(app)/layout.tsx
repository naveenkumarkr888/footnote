'use client';

import { useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { Menu, X } from 'lucide-react';
import { Sidebar } from '@/components/sidebar';
import { UploadsProvider } from '@/components/documents/uploads';
import { LogoMark } from '@/components/logo';
import { cn } from '@/lib/cn';

export default function AppLayout({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  // Close the mobile menu whenever the route changes.
  const pathname = usePathname();
  const [shownPath, setShownPath] = useState(pathname);
  if (pathname !== shownPath) {
    setShownPath(pathname);
    setOpen(false);
  }

  return (
    <UploadsProvider>
      <div className="flex h-dvh overflow-hidden">
        {/* Desktop sidebar */}
        <aside className="hidden w-72 shrink-0 border-r border-stone-200 bg-stone-50 lg:block">
          <Sidebar />
        </aside>

        {/* Mobile drawer */}
        <div className={cn('fixed inset-0 z-40 lg:hidden', open ? '' : 'pointer-events-none')}>
          <div
            className={cn('absolute inset-0 bg-stone-900/30 transition-opacity', open ? 'opacity-100' : 'opacity-0')}
            onClick={() => setOpen(false)}
            aria-hidden
          />
          <aside
            className={cn(
              'absolute inset-y-0 left-0 w-72 border-r border-stone-200 bg-stone-50 shadow-xl transition-transform',
              open ? 'translate-x-0' : '-translate-x-full',
            )}
          >
            <button
              onClick={() => setOpen(false)}
              className="absolute right-3 top-4 rounded-lg p-1.5 text-stone-500 hover:bg-stone-200"
              aria-label="Close menu"
            >
              <X className="size-5" />
            </button>
            <Sidebar onNavigate={() => setOpen(false)} />
          </aside>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-3 border-b border-stone-200 px-4 lg:hidden">
            <button
              onClick={() => setOpen(true)}
              className="-ml-1 rounded-lg p-1.5 text-stone-600 hover:bg-stone-100"
              aria-label="Open menu"
            >
              <Menu className="size-5" />
            </button>
            <LogoMark className="size-6" />
            <span className="font-serif text-lg font-semibold">Footnote</span>
          </header>
          <main className="min-h-0 flex-1">{children}</main>
        </div>
      </div>
    </UploadsProvider>
  );
}
