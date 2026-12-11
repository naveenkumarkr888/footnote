'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText, LogOut, MessageSquarePlus, Settings, Trash2 } from 'lucide-react';
import type { ConversationDTO } from '@footnote/shared';
import { api, errorMessage } from '@/lib/api';
import { keys, useConversations, useDocuments, useMe } from '@/lib/queries';
import { recencyGroup } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Logo } from './logo';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { useToast } from './ui/toast';
import { hardNavigate } from '@/lib/navigation';

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const documents = useDocuments();
  const conversations = useConversations();
  const [toDelete, setToDelete] = useState<ConversationDTO | null>(null);

  const groups = useMemo(() => {
    const out = new Map<string, ConversationDTO[]>();
    for (const c of conversations.data ?? []) {
      const g = recencyGroup(c.updatedAt);
      out.set(g, [...(out.get(g) ?? []), c]);
    }
    return [...out.entries()];
  }, [conversations.data]);

  const remove = useMutation({
    mutationFn: (id: string) => api(`/conversations/${id}`, { method: 'DELETE' }),
    onSuccess: (_data, id) => {
      queryClient.setQueryData<ConversationDTO[]>(keys.conversations, (all) => all?.filter((c) => c.id !== id));
      queryClient.removeQueries({ queryKey: keys.conversation(id) });
      if (pathname === `/chat/${id}`) router.push('/chat');
      setToDelete(null);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSettled: () => {
      queryClient.clear();
      hardNavigate('/login');
    },
  });

  const docCount = documents.data?.length;
  const navItem = (href: string, active: boolean) =>
    cn(
      'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors',
      active ? 'bg-stone-200/70 text-stone-900' : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900',
    );

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-4 pb-2 pt-4">
        <Link href="/chat" onClick={onNavigate} aria-label="Footnote">
          <Logo />
        </Link>
      </div>

      <div className="px-3 pt-2">
        <Link
          href="/chat"
          onClick={onNavigate}
          className="flex h-10 items-center justify-center gap-2 rounded-xl bg-stone-900 text-sm font-medium text-white hover:bg-stone-800"
        >
          <MessageSquarePlus className="size-4" aria-hidden />
          New chat
        </Link>
      </div>

      <nav className="space-y-0.5 px-3 pt-3">
        <Link
          href="/documents"
          onClick={onNavigate}
          className={navItem('/documents', pathname.startsWith('/documents'))}
        >
          <FileText className="size-4" aria-hidden />
          Documents
          {docCount !== undefined && <span className="ml-auto text-xs font-normal text-stone-500">{docCount}</span>}
        </Link>
      </nav>

      <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {conversations.isLoading && (
          <div className="space-y-2 px-2.5 pt-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-4 animate-pulse rounded bg-stone-200/70" style={{ width: `${70 - i * 12}%` }} />
            ))}
          </div>
        )}
        {groups.map(([label, items]) => (
          <div key={label} className="mb-4">
            <h3 className="px-2.5 pb-1 text-xs font-medium text-stone-500">{label}</h3>
            <ul className="space-y-0.5">
              {items.map((c) => {
                const active = pathname === `/chat/${c.id}`;
                return (
                  <li key={c.id} className="group relative">
                    <Link
                      href={`/chat/${c.id}`}
                      onClick={onNavigate}
                      className={cn(
                        'block truncate rounded-lg py-1.5 pl-2.5 pr-8 text-sm transition-colors',
                        active ? 'bg-stone-200/70 font-medium text-stone-900' : 'text-stone-700 hover:bg-stone-100',
                      )}
                      title={c.title}
                    >
                      {c.title}
                    </Link>
                    <button
                      onClick={() => setToDelete(c)}
                      className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-stone-400 opacity-0 hover:bg-stone-200 hover:text-stone-700 focus:opacity-100 group-hover:opacity-100"
                      aria-label={`Delete chat ${c.title}`}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {conversations.data?.length === 0 && (
          <p className="px-2.5 pt-1 text-sm text-stone-500">Your chats will appear here.</p>
        )}
      </div>

      <div className="border-t border-stone-200 p-3">
        <Link href="/settings" onClick={onNavigate} className={navItem('/settings', pathname === '/settings')}>
          <Settings className="size-4" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{me.data?.user.email ?? 'Settings'}</span>
        </Link>
        <button
          onClick={() => logout.mutate()}
          className={cn(navItem('', false), 'w-full')}
          disabled={logout.isPending}
        >
          <LogOut className="size-4" aria-hidden />
          Sign out
        </button>
      </div>

      <Dialog
        open={toDelete !== null}
        onClose={() => setToDelete(null)}
        title="Delete this chat?"
        description={
          <>
            <span className="font-medium text-stone-800">{toDelete?.title}</span> and all its messages will be
            permanently deleted. Your documents are not affected.
          </>
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setToDelete(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => toDelete && remove.mutate(toDelete.id)}>
              Delete chat
            </Button>
          </>
        }
      />
    </div>
  );
}
