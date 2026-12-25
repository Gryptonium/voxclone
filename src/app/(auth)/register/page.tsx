'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiClientError } from '@/lib/client';
import { Button, Card, Field, Input } from '@/components/ui';
import { ThemeToggle } from '@/components/theme-toggle';
import { Brand } from '@/components/brand';
import { GoogleAuthButton } from '@/components/google-auth-button';
import { AuthDivider, GoogleAuthError, useGoogleAuthError } from '@/components/google-auth-error';

export default function RegisterPage() {
  const router = useRouter();
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);
  const callbackError = useGoogleAuthError();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [terms, setTerms] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFieldErrors({});

    const errors: Record<string, string> = {};
    if (name.trim().length < 2) errors.name = 'Please enter your name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email address.';
    if (password.length < 10) errors.password = 'Password must be at least 10 characters.';
    else if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password))
      errors.password = 'Password must contain a letter and a number.';
    if (confirm !== password) errors.confirm = 'Passwords do not match.';
    if (!terms) errors.terms = 'You must accept the terms to continue.';
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setLoading(true);
    try {
      await api('/api/auth/register', {
        method: 'POST',
        body: { name, email, password, terms },
      });
      router.push('/dashboard');
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not create your account. Please try again.');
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
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Create your account</h1>
          <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
            You must sign in before uploading voice samples or generating speech — there is no anonymous voice cloning.
          </p>

          <GoogleAuthError message={oauthNotice ?? callbackError} />

          <div className="mt-6 flex flex-col gap-4">
            <GoogleAuthButton onUnavailable={setOauthNotice} />
            <AuthDivider />
          </div>

          <form onSubmit={submit} className="mt-6 flex flex-col gap-4" noValidate>
            <Field label="Full name" htmlFor="name" required error={fieldErrors.name}>
              <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ada Lovelace" autoComplete="name" required />
            </Field>
            <Field label="Email" htmlFor="email" required error={fieldErrors.email}>
              <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required />
            </Field>
            <Field
              label="Password"
              htmlFor="password"
              required
              hint="At least 10 characters with a letter and a number."
              error={fieldErrors.password}
            >
              <Input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />
            </Field>
            <Field label="Confirm password" htmlFor="confirm" required error={fieldErrors.confirm}>
              <Input id="confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
            </Field>

            <div className="flex items-start gap-2">
              <input
                id="terms"
                type="checkbox"
                checked={terms}
                onChange={(e) => setTerms(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-ink-300 text-signal-600 focus:ring-signal-500 dark:border-ink-600 dark:text-signal-400"
              />
              <label htmlFor="terms" className="text-xs leading-relaxed text-ink-600 dark:text-paper-300">
                I agree to use VoxClone Studio only for voices I own or have explicit authorization to use, to never
                impersonate public figures or unrelated individuals, and to always label generated audio as AI-created.
                {fieldErrors.terms && (
                  <span className="block font-medium text-rec-600 dark:text-rec-400">{fieldErrors.terms}</span>
                )}
              </label>
            </div>

            {error && (
              <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
                {error}
              </p>
            )}

            <Button type="submit" loading={loading} className="w-full">
              Create account
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-ink-500 dark:text-paper-400">
            Already have an account?{' '}
            <Link href="/login" className="font-semibold text-signal-600 hover:underline dark:text-signal-400">
              Log in
            </Link>
          </p>
        </Card>
      </div>
    </div>
  );
}
