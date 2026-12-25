'use client';

/**
 * M19A — the shared "Continue with Google" button.
 *
 * UI/navigation ONLY: it initiates the P3 server flow and never submits
 * identity claims or resolves accounts client-side. Two behaviors:
 *
 * 1. Preflight (mission §10): fetch the start route with `redirect: 'manual'`
 *    first. An opaque `opaqueredirect` means Google is configured — hand off
 *    to a real browser navigation. A readable 503 (unconfigured deployment)
 *    renders a sanitized inline message instead of landing the user on a raw
 *    JSON error page. This adds NO P3 surface: the route's 503 contract is
 *    unchanged and still carries nothing sensitive.
 * 2. One-shot activation (mission §9): during handoff the button disables
 *    with a truthful "Connecting to Google…" state; `pageshow` restores it
 *    after a back/bfcache return so the affordance never dead-ends.
 */
import { useEffect, useState } from 'react';
import { GoogleMark } from './google-mark';
import { cn } from './ui';

/** Sanitized message shown when the start route reports the 503 gate. */
export const GOOGLE_UNAVAILABLE_MESSAGE = 'Google sign-in is currently unavailable. Use email and password.';

/** The P3 start URL for an optional internal destination (encoded). */
export function googleStartHref(next?: string): string {
  return `/api/auth/google/start${next ? `?next=${encodeURIComponent(next)}` : ''}`;
}

export function GoogleAuthButton({
  next,
  onUnavailable,
  className,
}: {
  /** Validated-internal destination; the server re-validates (safeInternalNext). */
  next?: string;
  /** Called with the sanitized message when the provider is not configured. */
  onUnavailable?: (message: string) => void;
  className?: string;
}) {
  const [connecting, setConnecting] = useState(false);

  // A full navigation replaced this page — reset the transient state in case
  // the browser back-button restores this document from the bfcache.
  useEffect(() => {
    const reset = () => setConnecting(false);
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);

  const startUrl = googleStartHref(next);

  const begin = async () => {
    if (connecting) return;
    setConnecting(true);
    try {
      const res = await fetch(startUrl, { redirect: 'manual' });
      if (res.type === 'opaqueredirect' || res.status === 307 || res.status === 302) {
        // Google is configured — perform the real navigation to Google.
        window.location.assign(startUrl);
        return; // navigation unmounts this page; state stays for bfcache reset
      }
      // Readable failure (e.g. 503 unconfigured): sanitize and surface it.
      setConnecting(false);
      onUnavailable?.(GOOGLE_UNAVAILABLE_MESSAGE);
    } catch {
      setConnecting(false);
      onUnavailable?.(GOOGLE_UNAVAILABLE_MESSAGE);
    }
  };

  return (
    <button
      type="button"
      onClick={begin}
      disabled={connecting}
      aria-busy={connecting}
      className={cn('btn-secondary flex w-full items-center justify-center gap-2.5', connecting && 'opacity-70', className)}
    >
      <GoogleMark className="h-[18px] w-[18px] shrink-0" />
      {connecting ? 'Connecting to Google…' : 'Continue with Google'}
    </button>
  );
}
