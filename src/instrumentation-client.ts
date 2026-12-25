/**
 * Browser bootstrap for consent-controlled PostHog session replay.
 *
 * Next.js runs this file in the browser before hydration. It creates the
 * PostHog client with the locked-down config from `src/lib/posthog-replay.mjs`
 * (opted out, recording disabled, inputs and text masked) and then hands that
 * client to `mountBrowserReplay`, so the consent/route logic that runs here is
 * the same code `tests/posthog-replay.check.mjs` exercises offline.
 *
 * Nothing is captured until the user grants consent in Settings, and with no
 * project token and host configured this does nothing at all.
 */
import posthog from 'posthog-js';
import { buildReplayConfig } from './lib/posthog-replay.mjs';
import { mountBrowserReplay } from './lib/posthog-browser.mjs';

const token = (process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN ?? '').trim();
const host = (process.env.NEXT_PUBLIC_POSTHOG_HOST ?? '').trim();

if (typeof window !== 'undefined' && token !== '' && host !== '') {
  try {
    // Silent client: opted out, session recording disabled, privacy options set
    // locally so a remote project setting cannot loosen them.
    posthog.init(token, buildReplayConfig({ host }));
    // Reuses the client created above and drives consent + route changes.
    mountBrowserReplay({ sdk: posthog, token, host, win: window });
  } catch {
    // Replay is optional: a failed init must never affect the app.
  }
}
