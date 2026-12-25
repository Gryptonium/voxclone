'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, ApiClientError } from '@/lib/client';
import { Button, Card, Field, Input } from '@/components/ui';
import { ThemeToggle } from '@/components/theme-toggle';
import { Brand } from '@/components/brand';
import { GoogleAuthButton } from '@/components/google-auth-button';
import { AuthDivider, GoogleAuthError, useGoogleAuthError } from '@/components/google-auth-error';

export default function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get('next') ?? '/dashboard';
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);
  const callbackError = useGoogleAuthError();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await api('/api/auth/login', { method: 'POST', body: { email, password } });
      router.push(next);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not log in. Please try again.');
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-paper-50 px-4 py-10 dark:bg-ink-950">
      <div className="mb-8 flex items-center justify-between">
        <Brand />
        <ThemeToggle />
      </div>

      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center">
        <Card className="p-8">
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Welcome back</h1>
          <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">Log in to continue to your studio.</p>

          <GoogleAuthError message={oauthNotice ?? callbackError} />

          <div className="mt-6 flex flex-col gap-4">
            <GoogleAuthButton next={next} onUnavailable={setOauthNotice} />
            <AuthDivider />
          </div>

          <form onSubmit={submit} className="mt-6 flex flex-col gap-4" noValidate>
            <Field label="Email" htmlFor="email" required>
              <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required />
            </Field>
            <Field label="Password" htmlFor="password" required>
              <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••••" required />
            </Field>

            {error && (
              <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
                {error}
              </p>
            )}

            <Button type="submit" loading={loading} className="w-full">
              Log in
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-ink-500 dark:text-paper-400">
            No account yet?{' '}
            <Link href="/register" className="font-semibold text-signal-600 hover:underline dark:text-signal-400">
              Create one
            </Link>
          </p>
        </Card>
        <p className="mt-6 text-center font-mono text-xs uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
          VoxClone Studio only permits voices you own or have explicit authorization to use.
        </p>
      </div>
    </div>
  );
}
