import 'server-only';
import { env } from './env';

// ---------------------------------------------------------------- logging
const LEVELS: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Structured, redacted logger. Never log secrets, passwords, tokens or raw
 * request bodies. Error messages may contain user-provided text from provider
 * responses; keep messages truncated.
 */
export function log(level: 'debug' | 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>): void {
  if ((LEVELS[level] ?? 20) < (LEVELS[env.LOG_LEVEL] ?? 20)) return;
  const line = `[voxclone] ${new Date().toISOString()} ${level.toUpperCase()} ${msg}`;
  if (extra && Object.keys(extra).length > 0) {
    // eslint-disable-next-line no-console
    console[level === 'debug' ? 'log' : level](line, JSON.stringify(extra).slice(0, 1000));
  } else {
    // eslint-disable-next-line no-console
    console[level === 'debug' ? 'log' : level](line);
  }
}

// ---------------------------------------------------------------- ApiError
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
