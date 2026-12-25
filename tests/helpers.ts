import { vi } from 'vitest';
import { prisma } from '@/lib/db';
import { resetRateLimits } from '@/lib/rate-limit';

// ---------------------------------------------------------------- cookie jar
export const cookieStore = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    values,
    get(name: string) {
      const v = values.get(name);
      return v === undefined ? undefined : { name, value: v };
    },
    set(name: string, value: string, _options?: unknown) {
      values.set(name, value);
    },
    delete(name: string) {
      values.delete(name);
    },
    getAll() {
      return Array.from(values.entries()).map(([name, value]) => ({ name, value }));
    },
    clear() {
      values.clear();
    },
    getValue(name: string): string | undefined {
      return values.get(name);
    },
  };
});

vi.mock('next/headers', () => ({
  cookies: () => cookieStore,
}));

// ---------------------------------------------------------------- route calls
export type RouteFn = (req: Request, ctx?: { params: Record<string, string> }) => Promise<Response>;

export async function callRoute(
  fn: RouteFn,
  path: string,
  opts: { method?: string; body?: unknown; form?: FormData; headers?: Record<string, string> } = {},
  params: Record<string, string> = {}
): Promise<Response> {
  const headers = new Headers();
  headers.set('host', 'localhost:3000');
  headers.set('origin', 'http://localhost:3000');
  headers.set('x-forwarded-for', '203.0.113.10');
  headers.set('user-agent', 'vitest/1.0');
  headers.set('content-type', 'application/json');
  for (const [k, v] of Object.entries(opts.headers ?? {})) headers.set(k, v);

  let body: BodyInit | undefined;
  if (opts.form) {
    body = opts.form;
    headers.delete('content-type');
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
  }

  const req = new Request(`http://localhost:3000${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body,
  });
  return fn(req, { params });
}

export function csrfHeader(): Record<string, string> {
  const token = cookieStore.getValue('vc_csrf');
  return token ? { 'x-csrf-token': token } : {};
}

export async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

export async function registerUser(opts?: { name?: string; email?: string; password?: string }) {
  const email = opts?.email ?? `user-${Math.random().toString(36).slice(2, 12)}@test.dev`;
  const password = opts?.password ?? 'password-1234';
  const res = await callRoute(importedRegister, '/api/auth/register', {
    method: 'POST',
    body: { name: opts?.name ?? 'Test User', email, password, terms: true },
  });
  return { res, email, password };
}

// Lazy import to avoid a module-registration cycle at the top of this file.
import { POST as importedRegister } from '@/app/api/auth/register/route';

// ---------------------------------------------------------------- db reset
export async function resetDb(): Promise<void> {
  resetRateLimits();
  await prisma.consentRecord.deleteMany();
  await prisma.speechGeneration.deleteMany();
  await prisma.voiceSample.deleteMany();
  await prisma.voiceProfile.deleteMany();
  await prisma.usageRecord.deleteMany();
  await prisma.abuseReport.deleteMany();
  await prisma.auditEvent.deleteMany();
  await prisma.user.deleteMany();
}
