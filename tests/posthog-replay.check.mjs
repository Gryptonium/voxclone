/**
 * Offline check for the consent-controlled session-replay integration.
 *
 * It imports the controller and browser wiring the Next.js client entry mounts
 * (`src/lib/posthog-replay.mjs`, `src/lib/posthog-browser.mjs`) and drives them
 * with SDK/router/consent stubs. No network, no dotenv, no transpiler, no
 * framework runtime: run it with
 *
 *   node --test tests/posthog-replay.check.mjs
 *
 * The only configuration used is a synthetic project token passed explicitly to
 * the controller; the SDK itself is always a stub.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CONSENT,
  SENSITIVE_DOM_SELECTOR,
  SENSITIVE_ROUTE_PREFIXES,
  buildReplayConfig,
  createPostHogReplay,
  isSensitiveReplayPath,
  maskCapturedNetworkRequest,
  redactReplayUrl,
} from '../src/lib/posthog-replay.mjs';
import {
  ANALYTICS_CONSENT_KEY,
  createBrowserRouterSource,
  createConsentSource,
  mountBrowserReplay,
} from '../src/lib/posthog-browser.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SYNTHETIC_TOKEN = 'synthetic-project-token';
const US_HOST = 'https://us.i.posthog.com';
const EU_HOST = 'https://eu.i.posthog.com';

// ------------------------------------------------------------------- stubs
function createSdkStub(overrides = {}) {
  const calls = { init: [], optIn: 0, optOut: 0, start: [], stop: 0 };
  const sdk = {
    __loaded: false,
    init(token, config) {
      calls.init.push({ token, config });
      sdk.__loaded = true;
      return sdk;
    },
    opt_in_capturing(...args) {
      assert.equal(args.length, 0, 'opt_in_capturing must be called without arguments');
      calls.optIn += 1;
    },
    opt_out_capturing() {
      calls.optOut += 1;
    },
    startSessionRecording(...args) {
      calls.start.push(args);
    },
    stopSessionRecording() {
      calls.stop += 1;
    },
    sessionRecordingStarted() {
      return false;
    },
    ...overrides,
  };
  return { sdk, calls };
}

function createConsentStub(initial = CONSENT.UNKNOWN) {
  let state = initial;
  const listeners = new Set();
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      state = next;
      for (const listener of [...listeners]) listener();
    },
    listenerCount: () => listeners.size,
  };
}

function createRouterStub(initialPath = '/dashboard') {
  let pathname = initialPath;
  const listeners = new Set();
  return {
    getPathname: () => pathname,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    navigate(next) {
      pathname = next;
      for (const listener of [...listeners]) listener(next);
    },
    listenerCount: () => listeners.size,
  };
}

function createStorageStub(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    snapshot: () => Object.fromEntries(map),
  };
}

function createEventTargetStub() {
  const listeners = new Map();
  return {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent(event) {
      for (const listener of [...(listeners.get(event?.type) ?? [])]) listener(event);
      return true;
    },
    count: (type) => listeners.get(type)?.size ?? 0,
  };
}

function createWindowStub(pathname = '/dashboard') {
  const target = createEventTargetStub();
  const history = { pushState() {}, replaceState() {} };
  return {
    location: { pathname },
    history,
    addEventListener: target.addEventListener,
    removeEventListener: target.removeEventListener,
    dispatchEvent: target.dispatchEvent,
    listenerCount: target.count,
  };
}

function mount({ consent = CONSENT.GRANTED, pathname = '/dashboard', sdk = createSdkStub().sdk, router } = {}) {
  const consentSource = createConsentStub(consent);
  const routerSource = router ?? createRouterStub(pathname);
  const replay = createPostHogReplay({
    sdk,
    token: SYNTHETIC_TOKEN,
    host: US_HOST,
    consent: consentSource,
    router: routerSource,
  });
  replay.mount();
  return { replay, consent: consentSource, router: routerSource };
}

// ------------------------------------------------------- manifest and lock
test('the app manifest pins posthog-js 1.438.13 and the lock resolves it', () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));

  assert.equal(manifest.dependencies?.['posthog-js'], '1.438.13', 'manifest must pin the exact SDK version');

  const importer = lock.packages?.[''];
  assert.ok(importer, 'lock must describe the root importer');
  assert.equal(importer.dependencies?.['posthog-js'], '1.438.13', 'lock importer must pin the exact version');

  const resolved = lock.packages?.['node_modules/posthog-js'];
  assert.ok(resolved, 'lock must contain node_modules/posthog-js');
  assert.equal(resolved.version, '1.438.13');

  // The SDK genuinely resolves from this importer, at the pinned version.
  const require = createRequire(new URL('../package.json', import.meta.url));
  const installed = require('posthog-js/package.json');
  assert.equal(installed.version, '1.438.13');

  // No competing or secondary lock files.
  assert.equal(existsSync(path.join(ROOT, 'yarn.lock')), false, 'yarn.lock would make this integration ineligible');
  assert.equal(existsSync(path.join(ROOT, 'pnpm-lock.yaml')), false);
});

// ---------------------------------------------------------- missing config
test('missing token or host is a no-op: the SDK is never initialised', () => {
  for (const [token, host] of [
    ['', US_HOST],
    [SYNTHETIC_TOKEN, ''],
    ['   ', US_HOST],
    [SYNTHETIC_TOKEN, '   '],
  ]) {
    const { sdk, calls } = createSdkStub();
    const replay = createPostHogReplay({
      sdk,
      token,
      host,
      consent: createConsentStub(CONSENT.GRANTED),
      router: createRouterStub('/dashboard'),
    });
    replay.mount();
    replay.sync();
    assert.equal(calls.init.length, 0, `no init for token=${JSON.stringify(token)} host=${JSON.stringify(host)}`);
    assert.equal(calls.start.length, 0);
    assert.equal(replay.isRecording(), false);
  }
});

test('mountBrowserReplay without credentials does not touch the SDK', () => {
  const { sdk, calls } = createSdkStub();
  const win = createWindowStub('/dashboard');
  const consent = createConsentStub(CONSENT.GRANTED);
  const replay = mountBrowserReplay({ sdk, token: '', host: '', win, consent });
  assert.equal(calls.init.length, 0);
  assert.equal(calls.start.length, 0);
  assert.equal(calls.optIn, 0);
  assert.equal(calls.stop, 0);
  assert.equal(replay.isRecording(), false);
});

test('the real browser wiring records only after a saved grant', () => {
  const storage = createStorageStub();
  const win = createWindowStub('/dashboard');
  const target = createEventTargetStub();
  win.addEventListener = target.addEventListener;
  win.removeEventListener = target.removeEventListener;
  win.dispatchEvent = target.dispatchEvent;
  const consent = createConsentSource({ storage, target: win });
  const { sdk, calls } = createSdkStub();

  const replay = mountBrowserReplay({ sdk, token: SYNTHETIC_TOKEN, host: US_HOST, win, consent, router: createBrowserRouterSource({ win }) });
  assert.equal(calls.init.length, 1, 'the client is created once, opted out');
  assert.equal(calls.start.length, 0, 'nothing is recorded before consent');
  assert.equal(replay.isRecording(), false);

  consent.grant();
  assert.equal(calls.start.length, 1, 'a saved grant starts the recording');
  assert.equal(replay.isRecording(), true);

  consent.deny();
  assert.equal(replay.isRecording(), false);
  assert.equal(calls.optOut, 1);
  replay.dispose();
});

// ------------------------------------------------------------- consent gate
test('unknown consent never records (but the client starts opted out)', () => {
  const { sdk, calls } = createSdkStub();
  const { replay } = mount({ consent: CONSENT.UNKNOWN, sdk });
  assert.equal(calls.init.length, 1);
  assert.equal(calls.start.length, 0);
  assert.equal(calls.optIn, 0);
  assert.equal(replay.isRecording(), false);
  assert.equal(calls.init[0].config.opt_out_capturing_by_default, true);
});

test('denied consent never records and opts out', () => {
  const { sdk, calls } = createSdkStub();
  const { replay } = mount({ consent: CONSENT.DENIED, sdk });
  assert.equal(calls.start.length, 0);
  assert.equal(calls.optIn, 0);
  assert.equal(calls.optOut, 1);
  assert.equal(replay.isRecording(), false);
});

test('a safe grant opts in and starts exactly once', () => {
  const { sdk, calls } = createSdkStub();
  const { replay } = mount({ consent: CONSENT.GRANTED, sdk });
  replay.sync();
  replay.sync();
  assert.equal(calls.init.length, 1);
  assert.equal(calls.optIn, 1);
  assert.equal(calls.start.length, 1);
  assert.deepEqual(calls.start[0], [], 'startSessionRecording must not receive an override');
  assert.equal(replay.isRecording(), true);
});

test('remounting adds no duplicate init, start or listeners', () => {
  const { sdk, calls } = createSdkStub();
  const { replay, consent, router } = mount({ consent: CONSENT.GRANTED, sdk });
  replay.mount();
  replay.mount();
  assert.equal(calls.init.length, 1);
  assert.equal(calls.start.length, 1);
  assert.equal(calls.optIn, 1);
  assert.equal(consent.listenerCount(), 1);
  assert.equal(router.listenerCount(), 1);
});

test('identifier-bearing routes are sensitive and never recorded', () => {
  const sensitive = [
    '/login',
    '/register',
    '/settings',
    '/settings/security',
    '/admin',
    '/abuse',
    '/voices',
    '/voices/new',
    '/editor',
    '/api/auth/me',
    '/api/voices',
    `/voices/${'3f2b1c44-6a1d-4c66-9a3e-1c2b3d4e5f60'}`,
    `/courses/${'a1b2c3d4e5f60123456789ab'}`,
    '/editor/42',
  ];
  for (const route of sensitive) {
    assert.equal(isSensitiveReplayPath(route), true, `${route} must be sensitive`);
  }
  for (const route of ['/', '/dashboard', '/studio', '/history', '/pricing', '/server-status', '/courses']) {
    assert.equal(isSensitiveReplayPath(route), false, `${route} must be replayable`);
  }
  assert.equal(isSensitiveReplayPath(undefined), true, 'unknown routes are sensitive');
  assert.equal(isSensitiveReplayPath(''), true);
});

test('sensitive routes stop recording and safe routes resume it', () => {
  const { sdk, calls } = createSdkStub();
  const { replay, router } = mount({ consent: CONSENT.GRANTED, sdk });

  router.navigate('/settings');
  assert.equal(replay.isRecording(), false);
  assert.equal(calls.stop, 1);

  router.navigate('/dashboard');
  assert.equal(replay.isRecording(), true);
  assert.equal(calls.start.length, 2, 'resuming is a new start, not a duplicate one');
  assert.equal(calls.init.length, 1);
});

test('withdrawal stops capture and opts out; denied re-entry stays stopped', () => {
  const { sdk, calls } = createSdkStub();
  const { replay, consent, router } = mount({ consent: CONSENT.GRANTED, sdk });

  consent.set(CONSENT.DENIED);
  assert.equal(replay.isRecording(), false);
  assert.equal(calls.stop, 1);
  assert.equal(calls.optOut, 1);

  const startsAfterWithdrawal = calls.start.length;
  router.navigate('/studio');
  replay.sync();
  assert.equal(calls.start.length, startsAfterWithdrawal, 'denied consent must never record again');
  assert.equal(replay.isRecording(), false);
});

test('exit (dispose) stops capture, detaches listeners and still does not re-init', () => {
  const { sdk, calls } = createSdkStub();
  const { replay, consent, router } = mount({ consent: CONSENT.GRANTED, sdk });
  assert.equal(consent.listenerCount(), 1);
  assert.equal(router.listenerCount(), 1);

  replay.dispose();
  assert.equal(replay.isRecording(), false);
  assert.equal(calls.stop, 1);
  assert.equal(consent.listenerCount(), 0);
  assert.equal(router.listenerCount(), 0);

  replay.mount();
  assert.equal(calls.init.length, 1, 'a remount reuses the existing client');
  assert.equal(consent.listenerCount(), 1);
  assert.equal(router.listenerCount(), 1);
});

test('an existing initialised singleton keeps its settings (no second init)', () => {
  const { sdk, calls } = createSdkStub({ __loaded: true });
  const { replay } = mount({ consent: CONSENT.GRANTED, sdk });
  assert.equal(calls.init.length, 0, 'an existing client must not be initialised again');
  assert.equal(calls.start.length, 1);
  assert.equal(replay.isRecording(), true);
});

test('module-namespace imports are accepted', () => {
  const { sdk, calls } = createSdkStub();
  const replay = createPostHogReplay({
    sdk: { default: sdk },
    token: SYNTHETIC_TOKEN,
    host: EU_HOST,
    consent: createConsentStub(CONSENT.GRANTED),
    router: createRouterStub('/dashboard'),
  });
  replay.mount();
  assert.equal(calls.init.length, 1);
  assert.equal(calls.init[0].config.api_host, EU_HOST);
});

// ------------------------------------------------------------ SDK failures
test('SDK failures preserve the rest of the app', () => {
  const throwingInit = createSdkStub({
    init() {
      throw new Error('sdk exploded');
    },
  });
  const mute = { warn() {}, error() {} };
  const failing = createPostHogReplay({
    sdk: throwingInit.sdk,
    token: SYNTHETIC_TOKEN,
    host: US_HOST,
    consent: createConsentStub(CONSENT.GRANTED),
    router: createRouterStub('/dashboard'),
    logger: mute,
  });
  assert.doesNotThrow(() => failing.mount());
  assert.doesNotThrow(() => failing.sync());
  assert.equal(failing.isRecording(), false);

  const throwingStart = createSdkStub({
    startSessionRecording() {
      throw new Error('start failed');
    },
  });
  const started = createPostHogReplay({
    sdk: throwingStart.sdk,
    token: SYNTHETIC_TOKEN,
    host: US_HOST,
    consent: createConsentStub(CONSENT.GRANTED),
    router: createRouterStub('/dashboard'),
    logger: mute,
  });
  assert.doesNotThrow(() => started.mount());
  assert.equal(started.isRecording(), false);

  const brokenConsent = {
    get() {
      throw new Error('storage unavailable');
    },
    subscribe: () => () => {},
  };
  const { sdk, calls } = createSdkStub();
  const replay = createPostHogReplay({
    sdk,
    token: SYNTHETIC_TOKEN,
    host: US_HOST,
    consent: brokenConsent,
    router: createRouterStub('/dashboard'),
    logger: mute,
  });
  assert.doesNotThrow(() => replay.mount());
  assert.equal(calls.start.length, 0);
});

// ---------------------------------------------------------- privacy options
test('every recorded channel is disabled locally', () => {
  const config = buildReplayConfig({ host: US_HOST });
  assert.equal(config.api_host, US_HOST);
  assert.equal(config.opt_out_capturing_by_default, true);
  assert.equal(config.disable_session_recording, true);
  assert.equal(config.autocapture, false);
  assert.equal(config.capture_pageview, false);
  assert.equal(config.capture_pageleave, false);
  assert.equal(config.capture_dead_clicks, false);
  assert.equal(config.rageclick, false);
  assert.equal(config.capture_exceptions, false);
  assert.equal(config.capture_heatmaps, false);
  assert.equal(config.capture_performance, false);
  assert.equal(config.enable_recording_console_log, false);

  const recording = config.session_recording;
  assert.equal(recording.maskAllInputs, true);
  assert.equal(recording.maskTextSelector, '*');
  assert.equal(recording.recordBody, false);
  assert.equal(recording.recordHeaders, false);
  assert.deepEqual(recording.captureCanvas, { recordCanvas: false });
  assert.equal(recording.captureJsonLd, false);
  assert.equal(recording.blockClass, 'ph-no-capture');
  assert.equal(recording.blockSelector, SENSITIVE_DOM_SELECTOR);
  assert.equal(typeof recording.maskCapturedNetworkRequestFn, 'function');
  assert.equal(typeof recording.maskAttributeFn, 'function');
  assert.equal('sampling' in recording, false, 'no sampling override: project ingestion controls decide');
  assert.equal('before_send' in config, false, 'URL redaction is done by the replay hook, not before_send');

  // The selectors must actually name the sensitive subtrees.
  for (const selector of ['[data-ph-no-capture]', 'input[type="password"]', 'input[type="file"]', 'textarea']) {
    assert.ok(SENSITIVE_DOM_SELECTOR.includes(selector), `blockSelector must include ${selector}`);
  }
  assert.ok(SENSITIVE_ROUTE_PREFIXES.includes('/settings'));
  assert.ok(SENSITIVE_ROUTE_PREFIXES.includes('/api'));

  // Attribute masking hides URLs/images/labels but keeps styling selectors.
  assert.equal(recording.maskAttributeFn('class', 'card'), 'card');
  assert.equal(recording.maskAttributeFn('id', 'studio'), 'studio');
  assert.equal(recording.maskAttributeFn('style', 'color: red'), 'color: red');
  assert.equal(recording.maskAttributeFn('src', 'https://example.test/me.png'), '***');
  assert.equal(recording.maskAttributeFn('href', '/voices/42'), '***');
  assert.equal(recording.maskAttributeFn('aria-label', 'Email'), '***');
});

test('the controller initialises with the same locked-down config', () => {
  const { sdk, calls } = createSdkStub();
  mount({ consent: CONSENT.GRANTED, sdk });
  const config = calls.init[0].config;
  assert.equal(config.session_recording.maskAllInputs, true);
  assert.equal(config.session_recording.maskTextSelector, '*');
  assert.equal(config.session_recording.captureCanvas.recordCanvas, false);
  assert.equal(config.session_recording.captureJsonLd, false);
  assert.equal(config.session_recording.recordBody, false);
  assert.equal(config.session_recording.recordHeaders, false);
  assert.equal(config.capture_performance, false);
  assert.equal(config.enable_recording_console_log, false);
});

// ------------------------------------------------------------- URL redaction
test('the real replay URL hook strips query and fragment', () => {
  const hook = buildReplayConfig({ host: US_HOST }).session_recording.maskCapturedNetworkRequestFn;

  const safe = hook({ name: 'https://app.example.test/studio?text=secret-script#fragment', duration: 12 });
  assert.ok(safe, 'a safe URL is kept');
  assert.equal(safe.name, '/studio');
  assert.equal(safe.name.includes('secret-script'), false);
  assert.equal(safe.name.includes('?'), false);
  assert.equal(safe.name.includes('#'), false);

  assert.equal(hook({ name: '/dashboard?token=abc#x' }).name, '/dashboard');
  assert.equal(hook({ name: 'https://app.example.test/' }).name, '/');
});

test('the hook drops blocked, unsafe and unparseable URLs', () => {
  const hook = buildReplayConfig({ host: US_HOST }).session_recording.maskCapturedNetworkRequestFn;
  const dropped = [
    { name: 'https://app.example.test/settings?token=abc' },
    { name: 'https://app.example.test/login' },
    { name: '/api/auth/me?x=1' },
    { name: '/voices/3f2b1c44-6a1d-4c66-9a3e-1c2b3d4e5f60' },
    { name: 'javascript:alert(1)' },
    { name: 'data:text/html,<p>x' },
    { name: 'http://[::bad' },
    { name: 'not a url at all' },
    { name: '' },
    { name: undefined },
    null,
    'string',
  ];
  for (const entry of dropped) {
    assert.equal(hook(entry), null, `must drop ${JSON.stringify(entry)}`);
  }
});

test('the hook never forwards headers or bodies', () => {
  const masked = maskCapturedNetworkRequest({
    name: 'https://app.example.test/history?page=2',
    requestHeaders: { authorization: 'Bearer secret' },
    requestBody: '{"text":"free text"}',
    responseHeaders: { 'set-cookie': 'vc_session=secret' },
    responseBody: '{"email":"a@b.test"}',
    duration: 8,
  });
  assert.equal(masked.name, '/history');
  assert.equal(masked.requestBody, null);
  assert.equal(masked.responseBody, null);
  assert.equal(masked.requestHeaders, undefined);
  assert.equal(masked.responseHeaders, undefined);
  assert.equal(masked.duration, 8);
  assert.equal(redactReplayUrl('https://app.example.test/studio?x=1#y'), '/studio');
  assert.equal(redactReplayUrl('https://app.example.test/settings'), null);
  assert.equal(redactReplayUrl('not a url'), null);
});

// ----------------------------------------------------------- consent source
test('the real consent source only reports an explicit choice', () => {
  const empty = createConsentSource({ storage: createStorageStub(), target: createEventTargetStub() });
  assert.equal(empty.get(), CONSENT.UNKNOWN);

  const storage = createStorageStub();
  const target = createEventTargetStub();
  const consent = createConsentSource({ storage, target });
  let notifications = 0;
  const off = consent.subscribe(() => {
    notifications += 1;
  });

  consent.grant();
  assert.equal(consent.get(), CONSENT.GRANTED);
  assert.equal(storage.snapshot()[ANALYTICS_CONSENT_KEY], CONSENT.GRANTED);
  assert.equal(notifications, 1);

  consent.deny();
  assert.equal(consent.get(), CONSENT.DENIED);
  assert.equal(notifications, 2);

  consent.clear();
  assert.equal(consent.get(), CONSENT.UNKNOWN);
  assert.equal(notifications, 3);
  assert.equal(ANALYTICS_CONSENT_KEY in storage.snapshot(), false, 'clearing removes the stored decision');

  off();
  assert.equal(target.count('storage'), 0, 'cleanup removes the storage listener');

  // Cross-tab updates and garbage values.
  const other = createConsentSource({ storage, target });
  let otherNotified = 0;
  const offOther = other.subscribe(() => {
    otherNotified += 1;
  });
  storage.setItem(ANALYTICS_CONSENT_KEY, 'yes');
  target.dispatchEvent({ type: 'storage', key: ANALYTICS_CONSENT_KEY });
  assert.equal(other.get(), CONSENT.UNKNOWN, 'unrecognised values are unknown, never granted');
  assert.equal(otherNotified, 1);
  offOther();

  // Same-tab: the settings card's grant reaches the controller's source.
  const card = createConsentSource({ storage, target });
  const controllerSource = createConsentSource({ storage, target });
  let controllerNotified = 0;
  const offController = controllerSource.subscribe(() => {
    controllerNotified += 1;
  });
  card.grant();
  assert.equal(controllerSource.get(), CONSENT.GRANTED);
  assert.equal(controllerNotified, 1, 'the controller is notified exactly once');
  offController();
});

// ------------------------------------------------------------ browser router
test('the real router source follows client-side navigation and restores itself', () => {
  const win = createWindowStub('/dashboard');
  const originalPush = win.history.pushState;
  const router = createBrowserRouterSource({ win });
  assert.equal(router.getPathname(), '/dashboard');

  const seen = [];
  const off = router.subscribe((pathname) => seen.push(pathname));

  win.location.pathname = '/settings';
  win.history.pushState({}, '', '/settings');
  win.location.pathname = '/studio';
  win.history.replaceState({}, '', '/studio');
  assert.deepEqual(seen, ['/settings', '/studio']);

  off();
  assert.equal(win.history.pushState, originalPush, 'cleanup restores history');
  assert.equal(win.listenerCount('popstate'), 0);
  assert.equal(win.listenerCount('hashchange'), 0);
});

// ---------------------------------------------- the entry mounts this code
test('the Next.js client entry mounts the tested wiring', () => {
  const entry = readFileSync(path.join(ROOT, 'src/instrumentation-client.ts'), 'utf8');
  assert.match(entry, /import posthog from 'posthog-js';/);
  assert.match(entry, /import \{ buildReplayConfig \} from '\.\/lib\/posthog-replay\.mjs';/);
  assert.match(entry, /import \{ mountBrowserReplay \} from '\.\/lib\/posthog-browser\.mjs';/);
  assert.match(entry, /process\.env\.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN/);
  assert.match(entry, /process\.env\.NEXT_PUBLIC_POSTHOG_HOST/);
  // The entry creates the client with the same locked-down config the
  // controller uses, then hands that client to the tested wiring.
  assert.match(entry, /posthog\.init\(token, buildReplayConfig\(\{ host \}\)\)/);
  assert.match(entry, /mountBrowserReplay\(\{ sdk: posthog, token, host, win: window \}\)/);
  assert.equal(/\.init\(token, \{ *autocapture/.test(entry), false, 'the entry must not build its own SDK config');
});

test('no integration file carries a live PostHog credential', () => {
  const files = [
    'src/instrumentation-client.ts',
    'src/lib/posthog-browser.mjs',
    'src/lib/posthog-replay.mjs',
    'src/components/analytics-consent-card.tsx',
    '.env.example',
  ];
  for (const file of files) {
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    assert.equal(/\bph[ctx]_[A-Za-z0-9]{16,}/.test(text), false, `${file} must not contain a PostHog key literal`);
  }
  const example = readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  assert.match(example, /^NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN=""$/m);
  assert.match(example, /^NEXT_PUBLIC_POSTHOG_HOST=""$/m);
});

test('empty env placeholders mean the public token is never hard-coded', () => {
  const example = readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  const tokenLine = example.split('\n').find((line) => line.startsWith('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN='));
  const hostLine = example.split('\n').find((line) => line.startsWith('NEXT_PUBLIC_POSTHOG_HOST='));
  assert.equal(tokenLine, 'NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN=""');
  assert.equal(hostLine, 'NEXT_PUBLIC_POSTHOG_HOST=""');
});
