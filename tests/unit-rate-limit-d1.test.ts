import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sqliteD1, type D1Stmt } from './d1-sqlite';

// M19b Task 4 — shared rate limiting on D1. A real SQLite database stands in
// for D1, and the real migrations (0001 + 0002) create the table, so the
// upsert is exercised exactly as written.

const cf = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    if (!cf.db) throw new Error('no OpenNext context');
    return { env: { DB: cf.db } };
  },
}));

// Fresh modules per test: ensureD1Schema memoizes per isolate.
async function load() {
  vi.resetModules();
  return import('@/lib/rate-limit');
}

let now = 1_800_000_000_000;

beforeEach(() => {
  now = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(() => {
  cf.db = undefined;
  vi.restoreAllMocks();
});

describe('D1Store', () => {
  it('shares counts between independent store instances (isolates)', async () => {
    const { D1Store } = await load();
    const db = sqliteD1();
    const a = new D1Store(db);
    const b = new D1Store(db);

    expect((await a.incr('login:1.2.3.4', 60_000)).count).toBe(1);
    expect((await b.incr('login:1.2.3.4', 60_000)).count).toBe(2);
    expect((await a.incr('login:1.2.3.4', 60_000)).count).toBe(3);
    expect((await b.incr('login:5.6.7.8', 60_000)).count).toBe(1);
  });

  it('keeps the window end fixed, then resets once it has passed', async () => {
    const { D1Store } = await load();
    const store = new D1Store(sqliteD1());

    const first = await store.incr('k', 60_000);
    expect(first).toEqual({ count: 1, resetAt: now + 60_000 });

    now += 59_000;
    expect(await store.incr('k', 60_000)).toEqual({ count: 2, resetAt: first.resetAt });

    now += 2_000; // past resetAt
    expect(await store.incr('k', 60_000)).toEqual({ count: 1, resetAt: now + 60_000 });
  });

  it('prunes expired buckets at most once a minute', async () => {
    const { D1Store } = await load();
    const db = sqliteD1();
    const store = new D1Store(db);
    const rows = () => (db.raw.prepare('SELECT COUNT(*) AS n FROM "RateLimitBucket"').get() as { n: number }).n;

    await store.incr('old', 1_000);
    await store.incr('other', 1_000);
    expect(rows()).toBe(2);

    now += 30_000; // expired, but the last prune was under a minute ago
    await store.incr('fresh', 60_000);
    expect(rows()).toBe(3);

    now += 31_000;
    await store.incr('fresh', 60_000);
    expect(rows()).toBe(1);
  });

  it('falls back to memory when D1 fails', async () => {
    const { D1Store } = await load();
    const broken = {
      prepare(): D1Stmt {
        throw new Error('D1 unavailable');
      },
    };
    const store = new D1Store(broken);
    expect((await store.incr('k', 60_000)).count).toBe(1);
    expect((await store.incr('k', 60_000)).count).toBe(2);
  });
});

describe('RateLimiter on the hosted runtime', () => {
  it('uses D1 and denies exactly past the limit', async () => {
    const db = sqliteD1();
    cf.db = db;
    const { getRateLimiter } = await load();
    const limiter = getRateLimiter('test-action', 3, 60_000);

    const results = [];
    for (let i = 0; i < 4; i++) results.push((await limiter.check('user-1')).allowed);
    expect(results).toEqual([true, true, true, false]);

    // The count is in D1, not in this isolate's memory.
    const row = db.raw.prepare('SELECT "count" FROM "RateLimitBucket" WHERE "key" = ?').get('test-action:user-1') as {
      count: number;
    };
    expect(row.count).toBe(4);
  });
});
