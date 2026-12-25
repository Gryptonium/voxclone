import 'server-only';
import Redis from 'ioredis';
import { env } from './env';
import { log } from './errors';
import { d1Binding } from './runtime';
import { ensureD1Schema, type D1ExecLike } from './d1-schema';

// Sliding-window-ish rate limiting with pluggable storage.
// In-memory is the default; set REDIS_URL for a shared store across instances.
// On the hosted (Workers) runtime counts live in D1, shared by every isolate.

interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the current window resets (for Retry-After). */
  retryAfterSeconds: number;
}

interface RateLimitStore {
  incr(key: string, windowMs: number): Promise<{ count: number; resetAt: number }>;
}

class MemoryStore implements RateLimitStore {
  private buckets = new Map<string, { count: number; resetAt: number }>();
  private lastPrune = Date.now();

  reset(): void {
    this.buckets.clear();
  }

  async incr(key: string, windowMs: number): Promise<{ count: number; resetAt: number }> {
    // Opportunistic pruning to keep the map bounded.
    if (Date.now() - this.lastPrune > 60_000) {
      this.lastPrune = Date.now();
      const now = Date.now();
      for (const [k, v] of this.buckets) if (v.resetAt < now) this.buckets.delete(k);
    }
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      bucket = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    return { count: bucket.count, resetAt: bucket.resetAt };
  }
}

class RedisStore implements RateLimitStore {
  private redis: Redis | null = null;

  private client(): Redis {
    if (!this.redis) {
      this.redis = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
      this.redis.connect().catch((err) => {
        log('warn', 'Redis connection failed, rate limiting degraded', { message: String(err?.message ?? err) });
      });
    }
    return this.redis;
  }

  async incr(key: string, windowMs: number): Promise<{ count: number; resetAt: number }> {
    try {
      const client = this.client();
      const multi = client.multi().incr(`rl:${key}`).pttl(`rl:${key}`);
      const results = (await multi.exec()) as [[Error | null, number] | null, [Error | null, number] | null] | null;
      const count = results?.[0]?.[1] ?? 0;
      const ttl = results?.[1]?.[1] ?? -1;
      if (ttl < 0) {
        // Key had no TTL (first increment): expire it from now.
        await client.pexpire(`rl:${key}`, windowMs);
      }
      return { count, resetAt: Date.now() + (ttl > 0 ? ttl : windowMs) };
    } catch {
      // Fall back to memory when Redis is unavailable so the app keeps working.
      return memoryStore.incr(key, windowMs);
    }
  }
}

// One statement per check, so isolates racing on a key cannot interleave a
// read with a write: the window reset happens inside the upsert. SQLite
// evaluates every SET expression against the row's old values, and bare
// column names in DO UPDATE refer to the existing row.
const D1_INCR_SQL = `INSERT INTO "RateLimitBucket" ("key", "count", "resetAt") VALUES (?1, 1, ?2 + ?3)
ON CONFLICT ("key") DO UPDATE SET
  "count" = CASE WHEN "resetAt" < ?2 THEN 1 ELSE "count" + 1 END,
  "resetAt" = CASE WHEN "resetAt" < ?2 THEN ?2 + ?3 ELSE "resetAt" END
RETURNING "count", "resetAt"`;

const D1_PRUNE_SQL = `DELETE FROM "RateLimitBucket" WHERE "resetAt" < ?1`;

/** Per isolate: expired rows are deleted at most once a minute. */
let d1LastPrune = 0;

export class D1Store implements RateLimitStore {
  constructor(private readonly db: D1ExecLike) {}

  async incr(key: string, windowMs: number): Promise<{ count: number; resetAt: number }> {
    try {
      await ensureD1Schema(this.db);
      const now = Date.now();
      if (now - d1LastPrune > 60_000) {
        d1LastPrune = now;
        await this.db.prepare(D1_PRUNE_SQL).bind(now).run();
      }
      const row = (await this.db.prepare(D1_INCR_SQL).bind(key, now, windowMs).first()) as {
        count: number;
        resetAt: number;
      } | null;
      if (!row) throw new Error('rate-limit upsert returned no row');
      return { count: Number(row.count), resetAt: Number(row.resetAt) };
    } catch (err) {
      // Same degradation as Redis: per-isolate counts beat failing requests.
      log('warn', 'D1 rate-limit store failed, using memory', {
        message: String((err as Error)?.message ?? err),
      });
      return memoryStore.incr(key, windowMs);
    }
  }
}

const memoryStore = new MemoryStore();
let redisStore: RedisStore | null = null;

function getStore(): RateLimitStore {
  const db = d1Binding();
  if (db) return new D1Store(db);
  if (env.REDIS_URL) {
    redisStore ??= new RedisStore();
    return redisStore;
  }
  return memoryStore;
}

export class RateLimiter {
  constructor(
    private readonly action: string,
    private readonly limit: number,
    private readonly windowMs: number
  ) {}

  async check(identifier: string): Promise<RateLimitResult> {
    const { count, resetAt } = await getStore().incr(`${this.action}:${identifier}`, this.windowMs);
    const allowed = count <= this.limit;
    return { allowed, retryAfterSeconds: Math.max(1, Math.ceil((resetAt - Date.now()) / 1000)) };
  }
}

/** Convenience: single named limiter cache. */
const limiters = new Map<string, RateLimiter>();

export function getRateLimiter(action: string, limit?: number, windowMs?: number): RateLimiter {
  const key = `${action}|${limit ?? ''}|${windowMs ?? ''}`;
  let limiter = limiters.get(key);
  if (!limiter) {
    limiter = new RateLimiter(action, limit ?? 100, windowMs ?? 60_000);
    limiters.set(key, limiter);
  }
  return limiter;
}

/**
 * Clear all rate-limit state (in-memory only). Used by the test suite between
 * tests so limits do not leak across test files/assertions.
 */
export function resetRateLimits(): void {
  limiters.clear();
  memoryStore.reset();
  d1LastPrune = 0;
}
