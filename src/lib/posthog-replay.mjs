/**
 * Consent-controlled PostHog session replay for VoxClone Studio.
 *
 * This module is deliberately framework-free and dependency-free: the caller
 * injects the PostHog SDK, the router and the consent source, so the exact code
 * the browser entry mounts can be exercised offline against stubs
 * (see tests/posthog-replay.check.mjs).
 *
 * Privacy model
 *  - Nothing is captured until the user grants affirmative consent in Settings:
 *    the client is created opted out with session recording disabled, and only
 *    `opt_in_capturing()` + `startSessionRecording()` turn it on.
 *  - Recording never starts on auth, account, admin, abuse, voice-profile,
 *    editor or API routes, nor on any route that carries an identifier.
 *  - DOM text and input values are masked, sensitive subtrees are blocked, and
 *    canvas / JSON-LD / network bodies / headers / console logs / performance
 *    capture are switched off locally so a remote project setting cannot
 *    re-enable them.
 *  - Captured request URLs lose their query string and fragment; unsafe,
 *    unparseable or sensitive URLs are dropped entirely.
 */

export const CONSENT = Object.freeze({
  UNKNOWN: 'unknown',
  DENIED: 'denied',
  GRANTED: 'granted',
});

/**
 * Routes that must never appear in a replay: sign-in and sign-up, account and
 * admin settings, the abuse report form, voice-profile material, the audio
 * editor's free text, and every API call.
 */
export const SENSITIVE_ROUTE_PREFIXES = Object.freeze([
  '/login',
  '/register',
  '/settings',
  '/admin',
  '/abuse',
  '/voices',
  '/editor',
  '/api',
]);

/**
 * Subtrees blocked from snapshots. `ph-no-capture` (rrweb's default blockClass)
 * is kept as well; text masking alone still records attributes and image
 * sources, so credentials, file pickers and free-text editors are blocked.
 */
export const SENSITIVE_DOM_SELECTOR = [
  '[data-ph-no-capture]',
  '[data-ph-sensitive]',
  'input[type="password"]',
  'input[type="email"]',
  'input[type="hidden"]',
  'input[type="file"]',
  'textarea',
  '[contenteditable="true"]',
].join(', ');

/** Attributes whose values are replaced before a snapshot leaves the page. */
const SENSITIVE_ATTRIBUTE = /^(src|srcset|href|xlink:href|alt|title|aria-label|placeholder|value|data-.*)$/i;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID = /^[0-9a-f]{16,}$/i;
const NUMERIC_ID = /^\d+$/;
const LONG_TOKEN = /^[a-z0-9_-]{20,}$/i;
const MIXED_TOKEN = /^[a-z0-9_-]{8,}$/i;

const FALLBACK_ORIGIN = 'http://localhost.invalid';

/**
 * Mask a single DOM attribute value. Class/id/style stay intact so playback
 * still renders; URLs, image sources, labels and data-* payloads do not.
 */
export function maskReplayAttribute(name, value) {
  if (typeof value !== 'string' || value === '' || typeof name !== 'string') return value;
  return SENSITIVE_ATTRIBUTE.test(name) ? '***' : value;
}

/** True when a path segment looks like an id (uuid, hash, numeric or long token). */
function looksLikeIdentifier(segment) {
  if (!segment) return false;
  if (UUID.test(segment) || HEX_ID.test(segment) || NUMERIC_ID.test(segment) || LONG_TOKEN.test(segment)) {
    return true;
  }
  return MIXED_TOKEN.test(segment) && /\d/.test(segment);
}

/** Reduce any path-ish string to a leading-slash pathname, or null. */
function normalizePath(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (trimmed === '') return null;
  let pathname = trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      return null;
    }
  } else {
    const cut = pathname.search(/[?#]/);
    if (cut !== -1) pathname = pathname.slice(0, cut);
  }
  if (!pathname.startsWith('/')) pathname = `/${pathname}`;
  return pathname;
}

/**
 * True when a route must not be replayed. Unknown/empty input is treated as
 * sensitive so a missing route never means "record everything".
 */
export function isSensitiveReplayPath(input) {
  const pathname = normalizePath(input);
  if (pathname === null) return true;
  for (const prefix of SENSITIVE_ROUTE_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return true;
  }
  return pathname
    .split('/')
    .filter(Boolean)
    .some((segment) => looksLikeIdentifier(segment));
}

/**
 * Redact a captured URL down to its pathname: query string and fragment are
 * always removed, and unsafe schemes, unparseable URLs and sensitive routes are
 * dropped (null) instead of being sent.
 */
export function redactReplayUrl(rawUrl, { origin = FALLBACK_ORIGIN } = {}) {
  if (typeof rawUrl !== 'string') return null;
  const candidate = rawUrl.trim();
  if (candidate === '' || /\s/.test(candidate)) return null;
  let parsed;
  try {
    parsed = new URL(candidate, origin);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  const pathname = normalizePath(parsed.pathname);
  if (pathname === null) return null;
  if (isSensitiveReplayPath(pathname)) return null;
  return pathname;
}

/**
 * `session_recording.maskCapturedNetworkRequestFn`: also receives the replay
 * page URL for initial navigation entries. Returning null drops the URL (and,
 * for ordinary requests, the entry); headers and bodies are always cleared
 * because `recordBody`/`recordHeaders` are already false locally.
 */
export function maskCapturedNetworkRequest(data) {
  if (!data || typeof data !== 'object') return null;
  const safePath = redactReplayUrl(data.name);
  if (safePath === null) return null;
  return {
    ...data,
    name: safePath,
    requestHeaders: undefined,
    requestBody: null,
    responseHeaders: undefined,
    responseBody: null,
  };
}

/**
 * The full init config. Local values are authoritative: session-recording
 * options set here override the project's remote "Privacy and masking" and
 * canvas/JSON-LD defaults.
 */
export function buildReplayConfig({ host } = {}) {
  return {
    api_host: host,
    // New clients start silent: nothing leaves the page until the user opts in.
    opt_out_capturing_by_default: true,
    disable_session_recording: true,
    // No implicit capture channels of any kind.
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_dead_clicks: false,
    rageclick: false,
    capture_exceptions: false,
    capture_heatmaps: false,
    capture_performance: false,
    enable_recording_console_log: false,
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: '*',
      maskAttributeFn: maskReplayAttribute,
      blockClass: 'ph-no-capture',
      blockSelector: SENSITIVE_DOM_SELECTOR,
      recordBody: false,
      recordHeaders: false,
      captureCanvas: { recordCanvas: false },
      captureJsonLd: false,
      maskCapturedNetworkRequestFn: maskCapturedNetworkRequest,
    },
  };
}

function hasText(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/** Accept either `import posthog from 'posthog-js'` or the module namespace. */
function resolveSdk(sdk) {
  if (!sdk || typeof sdk !== 'object') return null;
  if (typeof sdk.init === 'function') return sdk;
  if (sdk.default && typeof sdk.default.init === 'function') return sdk.default;
  return null;
}

/**
 * Create the replay controller. Injected dependencies:
 *  - `sdk`: posthog-js module or singleton (init/opt_in/opt_out/start/stop);
 *  - `router`: `{ getPathname(), subscribe(fn) => unsubscribe }`;
 *  - `consent`: `{ get(), subscribe(fn) => unsubscribe }` returning a CONSENT value;
 *  - `token` / `host`: the public project token and the chosen US/EU host.
 */
export function createPostHogReplay({ sdk, router, consent, token, host, logger = console } = {}) {
  const hasCredentials = hasText(token) && hasText(host);
  const warn = (message, error) => {
    try {
      logger?.warn?.(`[posthog-replay] ${message}`, error);
    } catch {
      // logging must never break the caller
    }
  };

  let client = null;
  let initialized = false;
  let recording = false;
  let disposed = false;
  let listening = false;
  const unsubscribers = [];

  function ensureClient() {
    if (client) return client;
    if (initialized) return null;
    if (!hasCredentials) return null;
    initialized = true;
    const target = resolveSdk(sdk);
    if (!target) return null;
    try {
      // An existing singleton keeps its settings — never initialise twice.
      if (target.__loaded === true) {
        client = target;
        return client;
      }
      const created = target.init(token.trim(), buildReplayConfig({ host: host.trim() }));
      client = created && typeof created.opt_in_capturing === 'function' ? created : target;
      return client;
    } catch (error) {
      warn('init failed; replay stays off', error);
      return null;
    }
  }

  function startOnce() {
    const ph = ensureClient();
    if (!ph || recording) return false;
    try {
      if (typeof ph.sessionRecordingStarted === 'function' && ph.sessionRecordingStarted() === true) {
        recording = true;
        return false;
      }
      // Affirmative consent: opt in, then start with no override.
      ph.opt_in_capturing();
      ph.startSessionRecording();
      recording = true;
      return true;
    } catch (error) {
      warn('could not start recording', error);
      recording = false;
      return false;
    }
  }

  function stopOnce() {
    const wasRecording = recording;
    recording = false;
    const ph = client;
    if (!ph || typeof ph.stopSessionRecording !== 'function') return wasRecording;
    try {
      ph.stopSessionRecording();
    } catch (error) {
      warn('could not stop recording', error);
    }
    return wasRecording;
  }

  function optOut() {
    const ph = client;
    if (!ph || typeof ph.opt_out_capturing !== 'function') return;
    try {
      ph.opt_out_capturing();
    } catch (error) {
      warn('could not opt out', error);
    }
  }

  function readConsent() {
    try {
      const value = consent?.get?.();
      if (value === CONSENT.GRANTED || value === CONSENT.DENIED) return value;
      return CONSENT.UNKNOWN;
    } catch (error) {
      warn('consent source failed; treating consent as unknown', error);
      return CONSENT.UNKNOWN;
    }
  }

  function readPathname() {
    if (!router || typeof router.getPathname !== 'function') return '/';
    try {
      return router.getPathname();
    } catch (error) {
      warn('router failed; treating the route as sensitive', error);
      return null;
    }
  }

  function unsubscribe() {
    listening = false;
    for (const off of unsubscribers.splice(0)) {
      try {
        off();
      } catch {
        // a failing cleanup must not block the others
      }
    }
  }

  function subscribe() {
    if (listening) return;
    listening = true;
    const attach = (source) => {
      if (!source || typeof source.subscribe !== 'function') return;
      try {
        const off = source.subscribe(() => sync());
        if (typeof off === 'function') unsubscribers.push(off);
      } catch (error) {
        warn('could not subscribe', error);
      }
    };
    attach(router);
    attach(consent);
  }

  /** Reconcile the SDK with the current consent + route. Idempotent. */
  function sync() {
    if (disposed) return;
    const state = readConsent();
    if (state !== CONSENT.GRANTED) {
      stopOnce();
      // Withdrawal is an opt-out; unknown consent was never opted in.
      if (state === CONSENT.DENIED) optOut();
      return;
    }
    if (isSensitiveReplayPath(readPathname())) {
      stopOnce();
      return;
    }
    startOnce();
  }

  /** Mount (or remount) once: init at most once, one listener per source. */
  function mount() {
    disposed = false;
    ensureClient();
    unsubscribe();
    subscribe();
    sync();
    return api;
  }

  /** Stop and detach listeners without changing the stored consent decision. */
  function dispose() {
    unsubscribe();
    stopOnce();
    disposed = true;
  }

  const api = {
    mount,
    sync,
    dispose,
    isRecording: () => recording,
    isInitialized: () => client !== null,
  };

  return api;
}
