// Shared harness for the Vitest integration tests: invokes Next.js route
// handlers directly (no dev server) while mocking `next/headers` cookies() so
// session + CSRF cookies round-trip through an in-memory jar.
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { prisma } from '@/lib/db';
import { resetRateLimits } from '@/lib/rate-limit';
import { POST as registerRoute } from '@/app/api/auth/register/route';

// --------------------------------------------------------------- cookie mock
const { cookieJar, cookieStore } = vi.hoisted(() => {
  const jar = new Map<string, string>();
  return {
    cookieJar: jar,
    cookieStore: {
      getValue: (name: string) => jar.get(name),
      set: (name: string, value: string) => void jar.set(name, value),
      clear: () => void jar.clear(),
    },
  };
});

// Route handlers read/write cookies through next/headers. Hoisted above every
// import so it is registered before `@/lib/auth` loads next/headers.
vi.mock('next/headers', () => ({
  cookies: () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => void cookieJar.set(name, value),
    delete: (name: string) => void cookieJar.delete(name),
  }),
}));

export { cookieStore };

// -------------------------------------------------------------------- helpers
export function csrfHeader(): Record<string, string> {
  return { 'x-csrf-token': cookieJar.get('vc_csrf') ?? '' };
}

// `any` — tests navigate the response shape directly (e.g. body.user.email).
export function readJson(res: Response): Promise<any> {
  return res.json();
}

export interface CallOptions {
  method?: string;
  body?: unknown;
  form?: FormData;
  headers?: Record<string, string>;
}

// `any` ctx — route handlers declare their own concrete params type.
type RouteHandler = (...args: any[]) => Promise<Response>;

/** Invoke a route handler with a real Request, carrying the cookie jar. */
export async function callRoute(
  handler: RouteHandler,
  path: string,
  init: CallOptions = {},
  params?: Record<string, string>
): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  headers.set('host', 'localhost');
  const cookieHeader = [...cookieJar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  if (cookieHeader) headers.set('cookie', cookieHeader);

  let body: BodyInit | undefined;
  if (init.form) {
    body = init.form;
  } else if (init.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(init.body);
  }

  const req = new Request(`http://localhost${path}`, {
    method: init.method ?? 'GET',
    headers,
    body,
  });
  return handler(req, params ? { params } : undefined);
}

export async function registerUser(
  opts: { email?: string; password?: string; name?: string } = {}
): Promise<{ res: Response; email: string; password: string }> {
  const email = opts.email ?? `user-${randomUUID().slice(0, 8)}@test.dev`;
  const password = opts.password ?? 'password-1234';
  const res = await callRoute(registerRoute, '/api/auth/register', {
    method: 'POST',
    body: { name: opts.name ?? 'Test User', email, password, terms: true },
  });
  return { res, email, password };
}

/** Wipe all tables (children first) and clear in-memory rate-limit state. */
export async function resetDb(): Promise<void> {
  await prisma.speechGeneration.deleteMany();
  await prisma.consentRecord.deleteMany();
  await prisma.voiceSample.deleteMany();
  await prisma.voiceProfile.deleteMany();
  await prisma.usageLedger.deleteMany();
  await prisma.subscription.deleteMany();
  await prisma.auditEvent.deleteMany();
  await prisma.usageRecord.deleteMany();
  await prisma.abuseReport.deleteMany();
  await prisma.pronunciationCache.deleteMany();
  await prisma.pronunciationOverride.deleteMany();
  await prisma.user.deleteMany();
  resetRateLimits();
}

/**
 * Thin wrappers around the real storage report for tests that need a
 * before/after snapshot. The report aggregates Director cache categories
 * across every user namespace, so suites sharing tests/.tmp-storage must
 * assert deltas, not absolute sizes.
 */
export async function getStorageReportBefore() {
  const { getStorageReport } = await import('@/lib/system/storage-manager');
  return getStorageReport();
}

export async function getStorageReportAfter() {
  const { getStorageReport } = await import('@/lib/system/storage-manager');
  return getStorageReport();
}
