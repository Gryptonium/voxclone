// Prepares the test database before `vitest run`.
// 1. Ensures prisma/schema.sqlite.prisma exists (regenerates it if needed).
// 2. Generates the Prisma Client from the SQLite schema — unless it is
//    already in sync, in which case `prisma generate` is skipped entirely.
// 3. Pushes the schema into prisma/test.db (wiping any previous test data).
//
// Why skip: on Windows, a running dev server keeps the generated query-engine
// DLL (`query_engine-windows.dll.node`) loaded, so `prisma generate` fails
// with EPERM when it tries to replace the file — even when nothing changed.
// Since the dev server is typically left running while tests run, we compare
// the generated client's schema copy against the source schema (Prisma
// re-formats it, so the comparison is whitespace-insensitive) and only run
// the generator when a real change exists.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sqliteSchema = join(root, 'prisma', 'schema.sqlite.prisma');
const clientDir = join(root, 'node_modules', '.prisma', 'client');
const clientSchema = join(clientDir, 'schema.prisma');

if (!existsSync(sqliteSchema)) {
  execSync('node prisma/scripts/make-sqlite-schema.mjs', { stdio: 'inherit', cwd: root });
}

const env = { ...process.env, DATABASE_URL: 'file:./test.db' };

/** Prisma rewrites/re-formats the schema when generating, so compare content
 * with all whitespace stripped — formatting differences don't count, real
 * model changes always do. */
function normalized(content) {
  return content.replace(/\s+/g, '');
}

/** True when the generated client matches the SQLite schema AND the query
 * engine binary is present (a bare schema copy is not a usable client). */
function clientUpToDate() {
  if (!existsSync(clientSchema)) return false;
  let hasEngine = false;
  try {
    hasEngine = readdirSync(clientDir, { withFileTypes: true }).some(
      (e) => e.isFile() && e.name.endsWith('.node') && !e.name.includes('.tmp')
    );
  } catch {
    hasEngine = false;
  }
  return hasEngine && normalized(readFileSync(sqliteSchema, 'utf-8')) === normalized(readFileSync(clientSchema, 'utf-8'));
}

// Best-effort cleanup of `*.node.tmp*` leftovers from interrupted generates
// (a failed rename leaves `query_engine-windows.dll.node.tmp<pid>` behind).
try {
  for (const f of readdirSync(clientDir)) {
    if (f.includes('.node.tmp')) rmSync(join(clientDir, f), { force: true });
  }
} catch {
  // read-only client dir (e.g. pnpm) — nothing to clean
}

if (clientUpToDate()) {
  console.log('[test-db] Prisma Client is up to date — skipping prisma generate.');
} else {
  console.log('[test-db] generating Prisma Client (sqlite schema)...');
  try {
    execSync('npx prisma generate --schema prisma/schema.sqlite.prisma', { stdio: 'inherit', cwd: root, env });
  } catch (err) {
    // The up-to-date check above covers the common "nothing changed" case. If
    // a genuine schema change is blocked by the running dev server's lock on
    // the engine DLL, say so instead of failing cryptically.
    console.error('');
    console.error(
      '[test-db] prisma generate failed. If this is an EPERM file-lock error, the dev server is holding\n' +
        '[test-db] the query engine DLL open — stop it, then run: npx prisma generate --schema prisma/schema.sqlite.prisma\n'
    );
    throw err;
  }
}

console.log('[test-db] pushing schema into prisma/test.db...');
execSync('npx prisma db push --schema prisma/schema.sqlite.prisma --force-reset --skip-generate', {
  stdio: 'inherit',
  cwd: root,
  env,
});

console.log('[test-db] ready.');
