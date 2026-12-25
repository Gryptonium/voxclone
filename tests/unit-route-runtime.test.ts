import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

// M19b Task 3 — every API route is classified, every node-only handler is
// guarded, and the guard answers 503 NOT_AVAILABLE_HOSTED on the hosted site.

const cf = vi.hoisted(() => ({ hosted: false }));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    if (!cf.hosted) throw new Error('no OpenNext context');
    return { env: { DB: { prepare: () => { throw new Error('D1 must not be touched'); } } } };
  },
}));

import { ROUTE_RUNTIME } from '@/lib/route-runtime';
import { isHostedRuntime, requireNodeRuntime } from '@/lib/runtime';
import { ApiError } from '@/lib/errors';

const API_DIR = path.join(process.cwd(), 'src', 'app', 'api');

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return name === 'route.ts' ? [full] : [];
  });
}

function routeKey(file: string): string {
  const rel = path.relative(API_DIR, path.dirname(file)).split(path.sep).join('/');
  return rel ? `/api/${rel}` : '/api';
}

const files = routeFiles(API_DIR);

describe('route classification table', () => {
  it('classifies every route under src/app/api', () => {
    const missing = files.map(routeKey).filter((key) => !(key in ROUTE_RUNTIME));
    expect(missing).toEqual([]);
  });

  it('has no stale entries for routes that no longer exist', () => {
    const present = new Set(files.map(routeKey));
    expect(Object.keys(ROUTE_RUNTIME).filter((key) => !present.has(key))).toEqual([]);
  });

  it('guards every exported handler of every node-only route', () => {
    const unguarded: string[] = [];
    for (const file of files) {
      if (ROUTE_RUNTIME[routeKey(file)] !== 'node-only') continue;
      const src = readFileSync(file, 'utf8');
      const handlers = src.match(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g) ?? [];
      const guards = src.match(/requireNodeRuntime\(|nodeOnlyResponse\(/g) ?? [];
      if (handlers.length === 0 || guards.length < handlers.length) unguarded.push(routeKey(file));
    }
    expect(unguarded).toEqual([]);
  });
});

describe('runtime guard', () => {
  beforeEach(() => {
    cf.hosted = false;
  });

  it('is a no-op on Node', () => {
    expect(isHostedRuntime()).toBe(false);
    expect(() => requireNodeRuntime('Courses')).not.toThrow();
  });

  it('throws a 503 NOT_AVAILABLE_HOSTED ApiError on the hosted site', () => {
    cf.hosted = true;
    expect(isHostedRuntime()).toBe(true);
    try {
      requireNodeRuntime('Courses');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(503);
      expect((err as ApiError).code).toBe('NOT_AVAILABLE_HOSTED');
      expect((err as ApiError).message).toMatch(/^Courses is not available on the hosted site/);
    }
  });
});

describe('node-only routes on the hosted site', () => {
  beforeEach(() => {
    cf.hosted = true;
  });

  // One route per group; the guard runs before auth, CSRF or any D1 access.
  const cases: Array<[string, () => Promise<Response>]> = [
    ['director', async () => (await import('@/app/api/director/master/route')).POST(post('/api/director/master'))],
    ['courses', async () => (await import('@/app/api/director/course/projects/route')).GET(get('/api/director/course/projects') as never)],
    ['qa', async () => (await import('@/app/api/qa/route')).GET(get('/api/qa') as never)],
    ['system', async () => (await import('@/app/api/system/route')).GET(get('/api/system') as never)],
    [
      'audio edit',
      async () =>
        (await import('@/app/api/generations/[id]/edit/route')).POST(post('/api/generations/x/edit'), {
          params: Promise.resolve({ id: 'x' }),
        }),
    ],
  ];

  it.each(cases)('%s answers 503 NOT_AVAILABLE_HOSTED', async (_group, call) => {
    const res = await call();
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('NOT_AVAILABLE_HOSTED');
    expect(body.error.message).toMatch(/not available on the hosted site/);
  });

  it('/api/config reports hosted', async () => {
    const { GET } = await import('@/app/api/config/route');
    const body = (await (await GET()).json()) as { config: { hosted: boolean } };
    expect(body.config.hosted).toBe(true);
    cf.hosted = false;
    const local = (await (await GET()).json()) as { config: { hosted: boolean } };
    expect(local.config.hosted).toBe(false);
  });
});

function get(p: string): Request {
  return new Request(`http://localhost:3000${p}`);
}

function post(p: string): Request {
  return new Request(`http://localhost:3000${p}`, { method: 'POST', body: '{}' });
}
