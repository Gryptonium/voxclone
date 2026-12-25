import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { D1_MIGRATIONS } from '@/lib/d1-schema';

// Guards the hand-maintained D1 schema (src/lib/d1-schema.ts) against drift
// from the Prisma schema the app is generated from.

const ROOT = resolve(__dirname, '..');
const SQL_DIR = join(ROOT, 'prisma', 'd1');
const SCHEMA = join(ROOT, 'prisma', 'schema.sqlite.prisma');
const PRISMA_CLI = join(ROOT, 'node_modules', 'prisma', 'build', 'index.js');

const squash = (sql: string) => sql.replace(/\s+/g, ' ').trim();

function prisma(args: string[]) {
  return spawnSync(process.execPath, [PRISMA_CLI, ...args], { cwd: ROOT, encoding: 'utf8' });
}

describe('D1 schema versions', () => {
  it('are in strictly ascending version order', () => {
    const versions = D1_MIGRATIONS.map((m) => m.version);
    expect(versions).toEqual([...versions].sort());
    expect(new Set(versions).size).toBe(versions.length);
  });

  it('match prisma/d1/<version>.sql one to one', () => {
    const files = readdirSync(SQL_DIR).filter((f) => f.endsWith('.sql')).sort();
    expect(files).toEqual(D1_MIGRATIONS.map((m) => `${m.version}.sql`));
    for (const migration of D1_MIGRATIONS) {
      const onDisk = readFileSync(join(SQL_DIR, `${migration.version}.sql`), 'utf8');
      expect(squash(onDisk), migration.version).toBe(squash(migration.sql));
    }
  });

  it.skipIf(!existsSync(PRISMA_CLI))(
    'applied in order, produce exactly the Prisma SQLite schema',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'vc-d1-drift-'));
      try {
        const url = `file:${join(dir, 'drift.db').replace(/\\/g, '/')}`;
        const script = join(dir, 'all.sql');
        writeFileSync(script, D1_MIGRATIONS.map((m) => m.sql).join('\n'));
        execFileSync(process.execPath, [PRISMA_CLI, 'db', 'execute', '--url', url, '--file', script], {
          cwd: ROOT,
          stdio: 'pipe',
        });

        // --exit-code: 0 = no difference, 2 = schema differs.
        const diff = prisma(['migrate', 'diff', '--from-url', url, '--to-schema-datamodel', SCHEMA, '--script', '--exit-code']);
        expect(diff.status, `D1 versions drifted from ${SCHEMA}. Missing SQL:\n${diff.stdout}${diff.stderr}`).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000
  );
});
