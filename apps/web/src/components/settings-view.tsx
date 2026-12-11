'use client';

import { useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useMe } from '@/lib/queries';
import { formatBytes, formatDate } from '@/lib/format';
import { Button } from './ui/button';
import { Dialog } from './ui/dialog';
import { Field } from './ui/field';
import { Spinner } from './ui/spinner';
import { hardNavigate } from '@/lib/navigation';

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6">
      <h2 className="text-base font-semibold text-stone-900">{title}</h2>
      {description && <p className="mt-1 text-sm text-stone-500">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5 text-sm">
      <dt className="text-stone-500">{label}</dt>
      <dd className="min-w-0 break-words font-medium text-stone-800">{value}</dd>
    </div>
  );
}

export function SettingsView() {
  const me = useMe();
  const client = useQueryClient();
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSettled: () => {
      client.clear();
      hardNavigate('/login');
    },
  });

  const deleteAccount = useMutation({
    mutationFn: () => api('/auth/delete-account', { method: 'POST', json: { password } }),
    onSuccess: () => {
      client.clear();
      hardNavigate('/');
    },
    onError: (err) => setError(err instanceof ApiError ? (err.fields.password ?? err.message) : errorMessage(err)),
  });

  if (!me.data) {
    return (
      <div className="flex h-full items-center justify-center text-stone-400">
        <Spinner className="size-5" />
      </div>
    );
  }
  const { user, usage } = me.data;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-8 sm:px-6 lg:py-10">
        <h1 className="font-serif text-3xl font-semibold tracking-tight text-stone-900">Settings</h1>

        <Section title="Account">
          <dl className="divide-y divide-stone-100">
            {user.name && <Row label="Name" value={user.name} />}
            <Row label="Email" value={user.email} />
            <Row label="Member since" value={formatDate(user.createdAt)} />
          </dl>
          <Button variant="secondary" className="mt-4" loading={logout.isPending} onClick={() => logout.mutate()}>
            <LogOut className="size-4" aria-hidden />
            Sign out
          </Button>
        </Section>

        <Section title="Usage and limits">
          <dl className="divide-y divide-stone-100">
            <Row label="Documents" value={`${usage.documentCount} of ${usage.limits.maxDocuments}`} />
            <Row
              label="Storage"
              value={`${formatBytes(usage.storageBytes)} of ${formatBytes(usage.limits.maxStorageBytes)}`}
            />
            <Row label="Largest file" value={formatBytes(usage.limits.maxUploadBytes)} />
            <Row label="Longest PDF" value={`${usage.limits.maxPdfPages} pages`} />
          </dl>
        </Section>

        <Section
          title="Delete account"
          description="Permanently deletes your account, every document and version, and all your chats. This can't be undone."
        >
          <Button variant="danger" onClick={() => setDeleting(true)}>
            Delete my account
          </Button>
        </Section>
      </div>

      <Dialog
        open={deleting}
        onClose={() => {
          if (deleteAccount.isPending) return;
          setDeleting(false);
          setPassword('');
          setError(null);
        }}
        title="Delete your account?"
        description="Everything is deleted immediately: your documents, their files and search index, and your chats."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            deleteAccount.mutate();
          }}
        >
          <Field
            label="Enter your password to confirm"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={error ?? undefined}
            autoFocus
          />
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDeleting(false)} disabled={deleteAccount.isPending}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={deleteAccount.isPending} disabled={!password}>
              Delete everything
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
