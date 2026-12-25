#!/usr/bin/env node
/**
 * Preloads scripts/font-fallback-watch.cjs and runs `next dev` with any
 * extra args forwarded (see the watchdog's docblock for the why and how).
 *
 * `npm run dev` → `node scripts/with-font-watch.mjs dev`, cross-platform
 * (no shell env-prefix syntax). NODE_OPTIONS is appended to, preserving
 * anything the user already set. `next build` is intentionally NOT wrapped —
 * production builds already fail loudly on font-fetch errors.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

const command = process.argv[2];
const extraArgs = process.argv.slice(3); // e.g. `-p 3222` — must reach next
if (command !== 'dev') {
  console.error(`with-font-watch: unsupported command "${command ?? ''}" (expected "dev")`);
  process.exit(1);
}

// Absolute path — NODE_OPTIONS --require resolves relative paths against the
// process CWD, which is not guaranteed to be the repo root.
const preload = path.join(here, 'font-fallback-watch.cjs');
const existing = process.env.NODE_OPTIONS ?? '';
// Last-wins in Node: keep the user's flags, put our --require at the end.
process.env.NODE_OPTIONS = existing ? `${existing} --require=${preload}` : `--require=${preload}`;

const result = spawnSync(process.execPath, [require.resolve('next/dist/bin/next'), command, ...extraArgs], {
  stdio: 'inherit',
  env: process.env,
});
process.exit(result.status ?? 1);
