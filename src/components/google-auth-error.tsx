'use client';

/**
 * M19A — shared OAuth callback error rendering for /login and /register.
 *
 * Maps the P3 callback's sanitized ?error= codes to truthful, fixed copy
 * (mission §11/§12) — the browser never sees provider payloads, and this
 * module adds nothing new to that surface. The query string is cleaned up
 * via history.replaceState after render so error state doesn't linger or
 * re-trigger on refresh (mission §15).
 */
import { useEffect, useState } from 'react';

/** Fallback for codes that are not in the map (defense in depth). */
export const FALLBACK_GOOGLE_ERROR = 'We couldn\u2019t sign you in with Google. Please try again.';

export const GOOGLE_ERROR_MESSAGES: Record<string, string> = {
  AUTH_PROVIDER_UNAVAILABLE: 'Google sign-in is currently unavailable. Use email and password.',
  GOOGLE_CANCELLED: 'Google sign-in was cancelled. You can try again or use email and password.',
  GOOGLE_STATE_INVALID: 'We couldn\u2019t sign you in with Google. Please try again.',
  GOOGLE_TOKEN_INVALID: 'We couldn\u2019t sign you in with Google. Please try again.',
  GOOGLE_EMAIL_UNVERIFIED: 'Your Google account must have a verified email address.',
  INVALID_CREDENTIALS: 'We couldn\u2019t sign you in with Google.',
  ACCOUNT_LINK_REQUIRED:
    'An existing VoxClone account already uses this email. Sign in with your existing VoxClone account, then connect Google from Account Settings.',
};

/**
 * Pure decision logic for callback-error rendering — the single owner of
 * "which query state becomes which user message, and what the cleaned URL
 * looks like". The hook below is a thin window wrapper around this, which
 * keeps the logic node-testable without a DOM renderer.
 */
export function consumeOAuthErrorParams(search: string): {
  message: string | null;
  cleanedSearch: string;
} {
  const params = new URLSearchParams(search);
  const code = params.get('error');
  // error/email are OAuth-transient and always removed after consumption.
  params.delete('error');
  params.delete('email');
  const qs = params.toString();
  const cleanedSearch = qs ? `?${qs}` : '';
  if (!code) return { message: null, cleanedSearch };
  return {
    message: GOOGLE_ERROR_MESSAGES[code] ?? FALLBACK_GOOGLE_ERROR,
    cleanedSearch,
  };
}

/**
 * Consume the `error` (and optional `email`) query params on an auth page.
 * Returns the user-facing message, or null; cleans the URL either way.
 */
export function useGoogleAuthError(): string | null {
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const { message: resolved, cleanedSearch } = consumeOAuthErrorParams(window.location.search);
    if (resolved) setMessage(resolved);
    window.history.replaceState(null, '', window.location.pathname + cleanedSearch);
  }, []);

  return message;
}

/** Accessible rendering shared by both auth pages (role="alert"). */
export function GoogleAuthError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
      {message}
    </p>
  );
}

/** The "OR" divider between the Google button and the credential form. */
export function AuthDivider() {
  return (
    <div className="flex items-center gap-3" aria-hidden="true">
      <span className="h-px flex-1 bg-ink-200 dark:bg-ink-700" />
      <span className="text-xs font-medium uppercase tracking-wider text-ink-400 dark:text-paper-500">or</span>
      <span className="h-px flex-1 bg-ink-200 dark:bg-ink-700" />
    </div>
  );
}
