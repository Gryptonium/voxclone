# PostHog session replay — integration notes

Consent-controlled, fully masked session replay for one safe browser journey.
Nothing is recorded until the user grants consent in Settings, and no credential
is stored in the repository.

**Status:** code, privacy boundaries, the offline check and the browser build
are verified on Next 16. Private project setup and playback verification still
need the user (steps 4–5 below).

## 1. Repository facts recorded before editing

| Item | Value |
| --- | --- |
| Package manager | npm 11 / Node 24 (no `packageManager` field; `package-lock.json`, lockfileVersion 3) |
| Lockfiles at start | `package-lock.json` only — no `yarn.lock`, no `pnpm-lock.yaml` |
| SDK-importing workspace | the root package `voxclone-studio` (single-package repo); the SDK import lives in `src/instrumentation-client.ts`, so the root manifest and lock are the ones that pin it |
| Framework | Next.js 16.4.3 App Router (`src/` layout) → `instrumentation-client` entry (still the browser hook in Next 16) |
| `npm run typecheck` | pass |
| Lint | `npm run lint` no longer works on this repo: Next 16 removed `next lint`, so the script resolves `lint` as a directory. Linting the touched files with `npx eslint` (the repo's `.eslintrc.json`) passes. |
| `next build --webpack` | pass on Next 16.4.3 (re-verified after the upgrade commit) |

`package-lock.json` gained only the 12 packages `posthog-js` needs; the existing
Next.js entries in the lock are unchanged.

## 2. What was added

| File | Role |
| --- | --- |
| `src/instrumentation-client.ts` | Next.js browser entry. Statically imports `posthog-js`, reads the two public env values, creates the client with `buildReplayConfig()` (silent + masked) and hands it to the tested wiring. With a missing token or host it does nothing at all. |
| `src/lib/posthog-browser.mjs` | Browser adapters plus the `mountBrowserReplay` wiring the entry calls: the consent source, an App-Router-aware router source, and the mount call. Plain ESM so Node can import it directly (no transpiler). |
| `src/lib/posthog-replay.mjs` | The controller: init-once, consent/route state machine, locked-down config, URL redaction hook. Framework- and dependency-free; the SDK, router and consent source are injected. |
| `src/components/analytics-consent-card.tsx` | Settings card with the explicit grant / withdraw control. |
| `src/app/(app)/settings/page.tsx` | Renders that card. |
| `tests/posthog-replay.check.mjs` | Offline `node:test` check that drives the mounted controller with SDK/router/consent stubs. |
| `package.json` | `posthog-js@1.438.13` (exact) and a `test:replay` script. |
| `.env.example` | Empty `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` / `NEXT_PUBLIC_POSTHOG_HOST` placeholders. |
| `next.config.mjs` | Production CSP `connect-src` also allows the two PostHog capture hosts (the SDK is bundled, so `script-src` stays `'self'`). |

SDK resolution: `import posthog from 'posthog-js'` from the root package
resolves to `node_modules/posthog-js@1.438.13` (checked by the test through the
real Node resolver) and is bundled into the browser chunks — the built client
bundle contains the recorder and its `ph-no-capture` masking config. There is
one client, created once by the entry with the locked-down config; the
controller sees the existing `__loaded` client and reuses it instead of
initialising again. The SDK is bundled on every page (the documented PostHog
Next.js setup), so unconfigured deployments pay its download cost but capture
nothing.

## 3. Privacy boundaries

**Replayable (safe) journeys:** `/`, `/pricing`, `/dashboard`, `/studio`,
`/history`, `/courses`, `/quality-lab`, `/server-status`, `/diagnostics`.

**Never recorded** (an in-progress recording is stopped): `/login`, `/register`,
`/settings`, `/admin`, `/abuse`, `/voices`, `/editor`, `/api`, and any route with
an identifier-shaped path segment (uuid, hash, numeric id, long token). Unknown
or empty routes count as sensitive.

**SDK config** (all set locally, so a remote project setting cannot loosen them):

* new client starts silent: `opt_out_capturing_by_default: true`,
  `disable_session_recording: true`;
* channels off: `autocapture`, `capture_pageview`, `capture_pageleave`,
  `capture_dead_clicks`, `rageclick`, `capture_exceptions`,
  `capture_heatmaps`, `capture_performance`, `enable_recording_console_log`;
* `session_recording`: `maskAllInputs: true`, `maskTextSelector: "*"`,
  `recordBody: false`, `recordHeaders: false`,
  `captureCanvas: { recordCanvas: false }`, `captureJsonLd: false`,
  `blockClass: "ph-no-capture"`,
  `blockSelector` for password/email/hidden/file inputs, `textarea`,
  `[contenteditable="true"]`, `[data-ph-no-capture]`, `[data-ph-sensitive]`,
  and `maskAttributeFn` masking `src`/`srcset`/`href`/`alt`/`title`/`aria-label`/
  `placeholder`/`value`/`data-*` (image and attribute channels DOM text masking
  does not cover).

**URL redaction** (`session_recording.maskCapturedNetworkRequestFn`, which also
receives the replay page URL): everything is reduced to its pathname — query
string and fragment are always removed; `javascript:`, `data:`, other non-HTTP
schemes, unparseable URLs and sensitive routes are dropped entirely; captured
headers and bodies are cleared.

**Consent** (`vc_analytics_consent` in this browser's localStorage, explicit
decisions only — absent or unrecognised means *unknown*, which never records):

* granted → `opt_in_capturing()` then plain `startSessionRecording()` (no
  `true`, no override object, so project enablement, sampling, triggers,
  minimum duration and authorized domains still apply);
* denied → `stopSessionRecording()` + `opt_out_capturing()`, and staying
  stopped no matter how the route changes;
* exit (leaving the safe journey for a sensitive route, signing out, or
  unmounting) stops capture and detaches listeners without touching the
  decision.

## 4. Configure your project privately (needed for playback)

1. Create or sign in to a PostHog account and create a project. Use the
   **project token** (public, safe for the browser) — never a personal API key.
2. Put both values in `.env.local` (or your deployment environment). They are
   never committed and never pasted into chat:

   ```
   NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN="<your project token>"
   NEXT_PUBLIC_POSTHOG_HOST="https://us.i.posthog.com"   # or https://eu.i.posthog.com
   ```

   Both are required; there is no default host and an empty value keeps the
   integration completely off.
3. Restart the app (`npm run dev` or `npm run build && npm start`) so Next
   inlines the values into the browser bundle.
4. In the PostHog project settings, check: session recording enabled, sampling
   rate, any recording triggers, minimum duration, and authorized domains
   (add `localhost:3000` for local verification).

## 5. Verify masked playback privately

1. Run the app, sign in, open **Settings → Analytics & session replay** and
   click **Allow masked replay**.
2. Safe journey: `/dashboard` → `/studio` (type into the text/textarea fields,
   move a slider) → `/history` → `/dashboard`.
3. Open **Session replay** in PostHog and the newest recording: page URLs are
   path-only (no query string or fragment), text and input values are masked,
   blocked fields show placeholders, and no `/settings`, `/voices`, `/editor`,
   `/api` request or identifier URL appears.
4. Exit checks: click **Turn off and withdraw**, then keep clicking around —
   new activity must not appear; log out (redirect to `/login`) and confirm the
   recording ends there.

If playback is missing or shows anything unmasked, describe it without
credentials; that step stays unconfirmed until it passes.

## 6. Checks

```bash
npm run test:replay   # node --test tests/posthog-replay.check.mjs — 25 offline tests
npm run typecheck
npx eslint "src/components/analytics-consent-card.tsx" "src/instrumentation-client.ts" \
  "src/lib/posthog-replay.mjs" "src/lib/posthog-browser.mjs" "src/app/(app)/settings/page.tsx"
```

(`npm run lint` is not usable here: Next 16 dropped `next lint`. Fixing that
script is separate from this integration.)

The replay check imports the real controller and browser wiring (not a copy),
stubs the SDK/router/consent, and asserts: no init without token + host; unknown
and denied consent never record; a safe grant starts exactly once; remounts add
no duplicate init/start/listeners; sensitive routes, exit and withdrawal stop;
denied re-entry stays stopped; SDK failures leave the app working; every privacy
option is set; the real URL hook strips secrets and drops blocked/unsafe URLs;
new clients start opted out while an existing client is reused; and the Next.js
entry mounts that same code. It never touches the network.

Out of scope here: no deployment, no remote PostHog settings changes, no
credentials in the repository, no other application behaviour changes.
