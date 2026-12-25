'use strict';

/**
 * Loud next/font fallback watchdog.
 *
 * Why: `next/font/google` (Next 14) *silently* degrades to system fallback
 * fonts in development when Google Fonts cannot be reached at compile time.
 * The only trace is one webpack Log.error line that scrolls away, so
 * typography can silently regress while the app looks "fine" (see the
 * 2026-09-21 preview incident: dev came up after a restart with the network
 * unavailable and served system fonts for the whole session).
 *
 * How: next/font exposes no hook, so this module patches the compiled Google
 * loader via Module._load the first time Next requires it. In dev the loader
 * CATCHES fetch errors and returns fallback CSS (`font-family: '<Family>
 * Fallback'`) instead of throwing — exactly the silent degradation this
 * watchdog exposes: if the returned CSS is a fallback face, print a highly
 * visible banner and exit(2) so the failure surfaces in the terminal/log.
 * Production is untouched (the loader rethrows there, so `next build` already
 * fails loudly). next dev restarts normally once the network is available.
 *
 * Wired via scripts/with-font-watch.mjs (NODE_OPTIONS="--require") from the
 * `dev` npm script. Self-disables in the packaged exe so the offline build
 * never tries to download fonts. Pinned against Next.js upgrades by
 * tests/integration/font-fallback-watchdog.test.ts.
 */

const Module = require('module');

const FONT_LOADER_REQUEST = 'next/dist/compiled/@next/font/google/loader.js';

// Only guard development. The packaged exe (pkg snapshot) must never exit
// because it never downloads fonts at runtime, and production is not wired
// through the wrapper (`npm run build` runs plain `next build`).
const IS_PKG_SNAPSHOT = process.pkg !== undefined;

if (!IS_PKG_SNAPSHOT && process.env.NODE_ENV !== 'production') {
  patchModuleLoad();
}

function patchModuleLoad() {
  const originalLoad = Module._load;
  let patchedOnce = false;

  Module._load = function patchedLoad(request, parent, isMain) {
    // Normalize Windows backslashes before matching: webpack's require.resolve
    // hands loader-runner an absolute backslash path on Windows.
    if (!patchedOnce && typeof request === 'string' && request.replace(/\\/g, '/').endsWith(FONT_LOADER_REQUEST)) {
      patchedOnce = true;
      const exports = originalLoad.apply(this, arguments);
      try {
        patchGoogleLoader(exports);
      } catch (err) {
        // The watchdog must never break the build itself.
        console.error('[font-watchdog] could not patch next/font loader:', err && err.message);
      }
      return exports;
    }

    return originalLoad.apply(this, arguments);
  };
}

function patchGoogleLoader(loader) {
  const nextFn = loader && typeof loader.default === 'function' ? loader.default : null;
  if (!nextFn) return;

  loader.default = async function watchedFontLoader(...args) {
    const result = await nextFn.apply(this, args);

    const css = result && typeof result.css === 'string' ? result.css : '';
    const fallbackMatch = /font-family:\s*'([^']+?) Fallback'/.exec(css);
    if (!fallbackMatch) return result;

    const opts = args[0] ?? {};
    const fontFamily = opts.functionName || fallbackMatch[1] || 'unknown font';

    console.error(
      [
        '',
        '════════════════════════════════════════════════════════════════════',
        '  ⚠️  VOXCLONE FONT FALLBACK — typography is DEGRADED in this build',
        '════════════════════════════════════════════════════════════════════',
        `  next/font could not download "${fontFamily}" from Google Fonts.`,
        '  The dev server would silently serve system fallback fonts.',
        '  Exiting loudly (exit 2) so this cannot go unnoticed.',
        '',
        '  Fix: restore network access to fonts.googleapis.com /',
        '  fonts.gstatic.com, then restart the dev server.',
        '════════════════════════════════════════════════════════════════════',
        '',
      ].join('\n'),
    );
    process.exit(2);
  };
}
