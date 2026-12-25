import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1ExecLike, D1Migration, D1StmtLike } from '@/lib/d1-schema';

// ensureD1Schema keeps a per-isolate promise, so each test loads a fresh copy.
async function loadEnsure() {
  return (await import('@/lib/d1-schema')).ensureD1Schema;
}

/**
 * Fake D1 binding. Records every statement run, tracks which versions were
 * recorded in schema_migrations, and rejects the first `failRuns` runs.
 */
function fakeD1({ failRuns = 0, applied = [] as string[] } = {}) {
  let runs = 0;
  const versions = new Set(applied);
  const ran: string[] = [];
  const db: D1ExecLike = {
    prepare(sql: string): D1StmtLike {
      let bound: unknown[] = [];
      const stmt: D1StmtLike = {
        bind: (...values: unknown[]) => {
          bound = values;
          return stmt;
        },
        first: async () => (versions.has(String(bound[0])) ? { version: bound[0] } : null),
        run: async () => {
          runs += 1;
          if (runs <= failRuns) throw new Error('D1 unavailable');
          ran.push(sql);
          if (sql.startsWith('INSERT OR IGNORE INTO "schema_migrations"')) versions.add(String(bound[0]));
          return {};
        },
      };
      return stmt;
    },
  };
  return { db, ran, versions };
}

const MIGRATIONS: D1Migration[] = [
  { version: '0001_init', sql: 'CREATE TABLE "A" ("id" TEXT NOT NULL PRIMARY KEY);' },
  { version: '0002_next', sql: 'CREATE TABLE "B" ("id" TEXT NOT NULL PRIMARY KEY);\nCREATE INDEX "B_id_idx" ON "B"("id");' },
];

describe('ensureD1Schema', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('retries after a failed bootstrap instead of caching the rejection', async () => {
    const ensureD1Schema = await loadEnsure();
    const { db } = fakeD1({ failRuns: 1 });
    await expect(ensureD1Schema(db, MIGRATIONS)).rejects.toThrow('D1 unavailable');
    await expect(ensureD1Schema(db, MIGRATIONS)).resolves.toBeUndefined();

    // Once it has succeeded, later calls reuse the settled bootstrap.
    const again = ensureD1Schema(db, MIGRATIONS);
    expect(again).toBe(ensureD1Schema(db, MIGRATIONS));
    await expect(again).resolves.toBeUndefined();
  });

  it('applies every version in order on an empty database, idempotently', async () => {
    const ensureD1Schema = await loadEnsure();
    const { db, ran, versions } = fakeD1();
    await ensureD1Schema(db, MIGRATIONS);

    expect([...versions]).toEqual(['0001_init', '0002_next']);
    const ddl = ran.filter((sql) => !sql.includes('schema_migrations'));
    expect(ddl).toEqual([
      'CREATE TABLE IF NOT EXISTS "A" ("id" TEXT NOT NULL PRIMARY KEY)',
      'CREATE TABLE IF NOT EXISTS "B" ("id" TEXT NOT NULL PRIMARY KEY)',
      'CREATE INDEX IF NOT EXISTS "B_id_idx" ON "B"("id")',
    ]);
  });

  it('runs only the versions not yet recorded', async () => {
    const ensureD1Schema = await loadEnsure();
    const { db, ran, versions } = fakeD1({ applied: ['0001_init'] });
    await ensureD1Schema(db, MIGRATIONS);

    expect(ran.some((sql) => sql.includes('"A"'))).toBe(false);
    expect(ran.some((sql) => sql.includes('"B"'))).toBe(true);
    expect(versions.has('0002_next')).toBe(true);
  });

  it('does nothing when every version is already recorded', async () => {
    const ensureD1Schema = await loadEnsure();
    const { db, ran } = fakeD1({ applied: ['0001_init', '0002_next'] });
    await ensureD1Schema(db, MIGRATIONS);
    expect(ran).toEqual([]);
  });

  it('leaves a version unrecorded when its DDL fails, so it is retried', async () => {
    const ensureD1Schema = await loadEnsure();
    // 0001 applied; the schema_migrations create succeeds, then B's CREATE TABLE fails.
    const { db, versions } = fakeD1({ applied: ['0001_init'] });
    const failing: D1ExecLike = {
      prepare(sql: string) {
        const stmt = db.prepare(sql);
        if (sql.includes('"B"')) return { ...stmt, run: async () => Promise.reject(new Error('boom')) };
        return stmt;
      },
    };
    await expect(ensureD1Schema(failing, MIGRATIONS)).rejects.toThrow('boom');
    expect(versions.has('0002_next')).toBe(false);

    await ensureD1Schema(db, MIGRATIONS);
    expect(versions.has('0002_next')).toBe(true);
  });
});
