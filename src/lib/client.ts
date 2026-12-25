'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

// =============================================================== API client
export class ApiClientError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

async function ensureCsrfToken(): Promise<string> {
  const fromCookie = document.cookie
    .split('; ')
    .find((c) => c.startsWith('vc_csrf='));
  if (fromCookie) return fromCookie.split('=')[1];
  const res = await fetch('/api/auth/csrf', { credentials: 'same-origin' });
  const data = (await res.json()) as { token?: string };
  if (!data.token) throw new ApiClientError(500, 'CSRF_FAILED', 'Could not initialize session security.');
  return data.token;
}

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Raw (non-JSON) request body, e.g. an audio Blob. */
  raw?: BodyInit;
  /** Content-Type for the raw body (defaults to application/octet-stream). */
  contentType?: string;
  form?: FormData;
}

async function prepareRequest(opts: ApiOptions): Promise<{ method: string; headers: Record<string, string>; payload: BodyInit | undefined }> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  const isMutating = method !== 'GET';
  if (isMutating) headers['X-CSRF-Token'] = await ensureCsrfToken();

  let payload: BodyInit | undefined;
  if (opts.form) {
    payload = opts.form;
  } else if (opts.raw !== undefined) {
    headers['Content-Type'] = opts.contentType ?? 'application/octet-stream';
    payload = opts.raw;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(opts.body);
  }
  return { method, headers, payload };
}

export async function api<T = unknown>(path: string, opts: ApiOptions = {}): Promise<T> {
  const { method, headers, payload } = await prepareRequest(opts);
  const res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
  if (res.status === 204) return undefined as T;

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON response
  }

  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; details?: unknown } })?.error;
    throw new ApiClientError(
      res.status,
      err?.code ?? 'ERROR',
      err?.message ?? `Request failed (${res.status}).`,
      err?.details
    );
  }
  return data as T;
}

/**
 * Like api(), but returns the raw Response so callers can read a binary body
 * (e.g. a converted MP3 download). Uses the same CSRF/error handling.
 */
export async function apiResponse(path: string, opts: ApiOptions = {}): Promise<Response> {
  const { method, headers, payload } = await prepareRequest(opts);
  const res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
  if (!res.ok) {
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      // non-JSON error body
    }
    const err = (data as { error?: { code?: string; message?: string } })?.error;
    throw new ApiClientError(res.status, err?.code ?? 'ERROR', err?.message ?? `Request failed (${res.status}).`);
  }
  return res;
}

// =============================================================== hooks
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiClientError | null>(null);
  // loading starts TRUE so consumers never mistake "not yet started" for
  // "check complete" — AppShell relies on this to decide whether the session
  // has actually been verified before redirecting unauthenticated users.
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!path) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api<T>(path)
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((e) => {
        if (!cancelled) setError(e as ApiClientError);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, tick]);

  return { data, error, loading, refresh };
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: 'user' | 'admin';
}

export function useSession() {
  const { data, error, loading } = useApi<{ user: SessionUser }>('/api/auth/me');
  return { user: data?.user ?? null, loading, error };
}


// =============================================================== formatters
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const s = Math.round(seconds);
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return `${m}:${rest.toString().padStart(2, '0')}`;
}

export function formatDate(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatDateTime(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
