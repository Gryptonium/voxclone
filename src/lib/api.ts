import 'server-only';
import { z, ZodError } from 'zod';
import { ApiError, log } from './errors';
import { assertCsrf, requireUser } from './auth';
import { getRateLimiter } from './rate-limit';
import { isHostedRuntime, notAvailableHosted } from './runtime';
import type { User } from '@prisma/client';

// ---------------------------------------------------------------- responses
export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export const ok = (data: unknown) => json(data, 200);
export const created = (data: unknown) => json(data, 201);
export const noContent = () => new Response(null, { status: 204 });

// ---------------------------------------------------------------- body parse
export async function parseBody<TSchema extends z.ZodTypeAny>(schema: TSchema, req: Request): Promise<z.output<TSchema>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => ({
      path: i.path.join('.'),
      message: i.message,
    }));
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request body.', details);
  }
  return parsed.data;
}

// ---------------------------------------------------------------- auth wrapper
export async function requireAuthedRequest(req: Request): Promise<{ session: { id: string; email: string; name: string }; dbUser: User }> {
  // Authenticate before CSRF so unauthenticated callers receive 401 rather
  // than the 403 a missing CSRF token would produce; CSRF is only meaningful
  // once a session exists.
  const auth = await requireUser();
  // CSRF guards state-changing requests only: the API client sends the
  // double-submit header solely on mutations, and read-only requests must
  // not fail with CSRF_FAILED (this exact trap broke the server-status page,
  // whose GET route loads through here). Safe methods (GET/HEAD/OPTIONS) may
  // omit the token — but if a client sends one anyway, it must be valid.
  const isSafeMethod = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (!isSafeMethod || req.headers.get('x-csrf-token')) {
    await assertCsrf(req);
  }
  return auth;
}

/** Authenticate and require the `admin` role (403 for regular users). */
export async function requireAdmin(req: Request): Promise<{ session: { id: string; email: string; name: string }; dbUser: User }> {
  const auth = await requireAuthedRequest(req);
  if (auth.dbUser.role !== 'admin') {
    throw new ApiError(403, 'FORBIDDEN', 'Administrator access required.');
  }
  return auth;
}

/** Require the admin role for read-only endpoints (no CSRF header needed). */
export async function requireAdminUser(): Promise<{ session: { id: string; email: string; name: string }; dbUser: User }> {
  const auth = await requireUser();
  if (auth.dbUser.role !== 'admin') {
    throw new ApiError(403, 'FORBIDDEN', 'Administrator access required.');
  }
  return auth;
}

// ---------------------------------------------------------------- rate limits
/**
 * Enforce a rate limit for an action. Throws ApiError(429) when exceeded.
 */
export async function enforceRateLimit(action: string, identifier: string, limit?: number, windowMs?: number): Promise<void> {
  const limiter = getRateLimiter(action, limit, windowMs);
  const result = await limiter.check(identifier);
  if (!result.allowed) {
    throw new ApiError(429, 'RATE_LIMITED', 'Too many requests. Please wait a moment and try again.', {
      retryAfterSeconds: result.retryAfterSeconds,
    });
  }
}

export function userRateKey(userId: string, ip: string): string {
  return `${userId}|${ip}`;
}

// ---------------------------------------------------------------- error mapping
export function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) {
    return json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
  }
  if (err instanceof ZodError) {
    const details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    return json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid input.', details } }, 400);
  }
  // Sanitized logging: message only, never request bodies or secrets.
  const message = err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500);
  log('error', 'Unhandled error', { message });
  return json(
    { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again later.' } },
    500
  );
}

/** Wrap a route handler with structured error handling. */
export const handle = (fn: () => Promise<Response>): Promise<Response> =>
  Promise.resolve()
    .then(fn)
    .catch(errorResponse);

/**
 * requireNodeRuntime for handlers not wrapped in handle(): the 503 response
 * on the hosted site, otherwise null. `const hosted = nodeOnlyResponse(...);
 * if (hosted) return hosted;` as the handler's first line.
 */
export function nodeOnlyResponse(feature: string): Response | null {
  return isHostedRuntime() ? errorResponse(notAvailableHosted(feature)) : null;
}
