'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PASSWORD_MIN_LENGTH } from '@footnote/shared';
import { api, ApiError } from '@/lib/api';
import { Button } from './ui/button';
import { Field } from './ui/field';
import { Logo } from './logo';

/** Only same-site paths are allowed as a post-login destination. */
function safeNext(value: string | null): string {
  return value && value.startsWith('/') && !value.startsWith('//') ? value : '/chat';
}

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setError(null);
    setFields({});
    try {
      await api(mode === 'login' ? '/auth/login' : '/auth/signup', {
        method: 'POST',
        json: Object.fromEntries(form.entries()),
      });
      // App pages are static shells that load data from the API, so no server refresh is needed.
      queryClient.clear();
      router.replace(safeNext(params.get('next')));
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        if (Object.keys(err.fields).length === 0) setError(err.message);
      } else {
        setError('Something went wrong. Please try again.');
      }
      setPending(false);
    }
  }

  const isLogin = mode === 'login';
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4 py-12">
      <Link href="/" aria-label="Footnote home">
        <Logo />
      </Link>
      <div className="mt-8 w-full max-w-sm rounded-3xl border border-stone-200 bg-white p-7 shadow-sm">
        <h1 className="font-serif text-2xl font-semibold">{isLogin ? 'Welcome back' : 'Create your account'}</h1>
        <p className="mt-1 text-sm text-stone-600">
          {isLogin ? 'Sign in to your documents.' : 'Your documents stay private to you.'}
        </p>
        <form onSubmit={onSubmit} className="mt-6 space-y-4" noValidate>
          {!isLogin && (
            <Field label="Name" name="name" autoComplete="name" placeholder="Optional" error={fields.name} />
          )}
          <Field label="Email" name="email" type="email" autoComplete="email" required error={fields.email} />
          <Field
            label="Password"
            name="password"
            type="password"
            autoComplete={isLogin ? 'current-password' : 'new-password'}
            required
            minLength={isLogin ? undefined : PASSWORD_MIN_LENGTH}
            hint={isLogin ? undefined : `At least ${PASSWORD_MIN_LENGTH} characters.`}
            error={fields.password}
          />
          {error && (
            <p role="alert" className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {error}
            </p>
          )}
          <Button type="submit" loading={pending} className="w-full">
            {isLogin ? 'Sign in' : 'Create account'}
          </Button>
        </form>
      </div>
      <p className="mt-6 text-sm text-stone-600">
        {isLogin ? 'New to Footnote? ' : 'Already have an account? '}
        <Link
          href={{
            pathname: isLogin ? '/signup' : '/login',
            query: params.get('next') ? { next: params.get('next') } : {},
          }}
          className="font-medium text-accent-700 hover:underline"
        >
          {isLogin ? 'Create an account' : 'Sign in'}
        </Link>
      </p>
    </div>
  );
}
