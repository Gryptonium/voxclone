/**
 * Pin for the loud next/font fallback watchdog (scripts/font-fallback-watch.cjs).
 *
 * Drives the REAL compiled @next/font Google loader from node_modules in a
 * child process, with the watchdog preloaded and a dead HTTPS_PROXY, then
 * asserts the FONT FALLBACK banner fires and the process exits with code 2.
 *
 * The point is upgrade protection: the watchdog wraps a Next.js-internal
 * module whose fallback signature (dev catch → `'<Family> Fallback'` CSS)
 * can change on any `next` upgrade. A signature change makes this test fail
 * (no banner, exit 0/timeout) instead of letting the watchdog go inert.
 *
 * This is a true end-to-end pin, not a frozen internal mock: the child
 * requires the actual loader exactly as webpack's loader-runner does
 * (absolute backslash-or-forward-slash path), which also proves the
 * Module._load path-matching works with real require strings.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..', '..'); // file → integration → tests → root
const LOADER_PATH = join(root, 'node_modules', 'next', 'dist', 'compiled', '@next', 'font', 'google', 'loader.js');
const WATCHDOG_PATH = join(root, 'scripts', 'font-fallback-watch.cjs');

const DRIVER = `
// Child driver: the preload installed the watchdog patch. Now call the REAL
// loader exactly as webpack's loader-runner does — an absolute path require
// and the loader-runner contract (functionName, data[0] font options,
// emitFontFile callback that materializes the font file).
const loader = require(process.env.LOADER_PATH).default;
loader({
  functionName: 'IBM_Plex_Mono',
  data: [{ adjustFontFallback: false, subsets: ['latin'], weight: '400' }],
  emitFontFile: () => '/_next/static/media/watchdog-pin.woff2',
  isDev: true,
  isServer: true,
})
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.log('LOADER_THREW ' + String(err && err.message).replace(/\\n/g, ' ').slice(0, 120));
    process.exit(3);
  });
`;

function runChild(env: Partial<NodeJS.ProcessEnv>) {
  return spawnSync(process.execPath, ['--require', WATCHDOG_PATH, '-e', DRIVER], {
    // NODE_OPTIONS must not leak from the vitest worker — it points at the
    // test runner's own preload and crashes the plain child at startup.
    env: { ...process.env, ...env, NODE_OPTIONS: '', LOADER_PATH },
    encoding: 'utf8',
    timeout: 120_000,
  });
}

describe('font-fallback watchdog pin (real @next/font loader, child process)', () => {
  it('dead network → FONT FALLBACK banner fires and the process exits 2', () => {
    const res = runChild({ HTTPS_PROXY: 'http://127.0.0.1:3333' });
    const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;

    expect(res.status).toBe(2);
    expect(out).toContain('FONT FALLBACK');
    expect(out).toContain('IBM_Plex_Mono');
  }, 150_000);

  it('healthy network → loader returns real CSS, watchdog stays silent', (ctx) => {
    // Requires internet; a healthy run is the control proving the watchdog
    // does not fire when the real loader succeeds. An unreachable network is
    // ENVIRONMENTAL — report SKIPPED, never a pass.
    const probe = spawnSync(process.execPath, ['-e', 'require("https").get("https://fonts.googleapis.com", r => process.exit(0)).on("error", () => process.exit(1))'], { timeout: 10_000 });
    if (probe.status === 1) {
      ctx.skip();
      return;
    }

    const res = runChild({});
    const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;

    // Exit 0 means the real loader resolved; a fallback would have been
    // intercepted (banner + exit 2) before the driver's .then ever ran.
    expect(res.status).toBe(0);
    expect(out).not.toContain('FONT FALLBACK');
    expect(out).not.toContain('LOADER_THREW');
  }, 150_000);
});
