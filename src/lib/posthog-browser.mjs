/**
 * Browser adapters for the replay controller: the consent source the user
 * controls from Settings, and a router source that follows App Router
 * navigations (which update `history` without a reload). Both accept injected
 * `window`/`storage` so they can be exercised offline.
 */

import { CONSENT, createPostHogReplay } from './posthog-replay.mjs';

/** Explicit decision only — an absent or unrecognised value is "unknown". */
export const ANALYTICS_CONSENT_KEY = 'vc_analytics_consent';
export const ANALYTICS_CONSENT_EVENT = 'vc:analytics-consent';

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Read/write the user's explicit analytics-consent decision.
 *
 * Nothing is ever inferred: `get()` returns granted only for a stored
 * "granted" the user chose, denied only for a stored "denied", and unknown for
 * everything else (including a missing entry or unreadable storage).
 */
export function createConsentSource({ storage = defaultStorage(), target = globalThis.window } = {}) {
  const listeners = new Set();

  function read() {
    try {
      return storage?.getItem(ANALYTICS_CONSENT_KEY) ?? null;
    } catch {
      return null;
    }
  }

  function get() {
    const raw = read();
    if (raw === CONSENT.GRANTED) return CONSENT.GRANTED;
    if (raw === CONSENT.DENIED) return CONSENT.DENIED;
    return CONSENT.UNKNOWN;
  }

  let broadcasting = false;

  function notifyLocal() {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // a listener error must not stop the others
      }
    }
  }

  function broadcast() {
    // Other sources in this tab (the controller, the settings card) listen for
    // this event; this instance is told directly so it is not notified twice.
    broadcasting = true;
    try {
      target?.dispatchEvent?.(new Event(ANALYTICS_CONSENT_EVENT));
    } catch {
      // no window (e.g. tests) — nothing to broadcast
    } finally {
      broadcasting = false;
    }
    notifyLocal();
  }

  function write(value) {
    try {
      storage?.setItem(ANALYTICS_CONSENT_KEY, value);
    } catch {
      // Storage can be unavailable (private mode, quota); the controller stays
      // on its previous decision rather than guessing.
    }
    broadcast();
  }

  function grant() {
    write(CONSENT.GRANTED);
  }

  function deny() {
    write(CONSENT.DENIED);
  }

  /** Forget the decision so it returns to "unknown" (capture stays off). */
  function clear() {
    try {
      storage?.removeItem(ANALYTICS_CONSENT_KEY);
    } catch {
      // ignore
    }
    broadcast();
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    let active = true;
    const handler = () => {
      if (active) listener();
    };
    listeners.add(handler);
    const onStorage = (event) => {
      if (!event || event.key === null || event.key === undefined || event.key === ANALYTICS_CONSENT_KEY) {
        handler();
      }
    };
    const onLocalChange = () => {
      // Ignore the echo of this instance's own write.
      if (!broadcasting) handler();
    };
    try {
      target?.addEventListener?.('storage', onStorage);
      target?.addEventListener?.(ANALYTICS_CONSENT_EVENT, onLocalChange);
    } catch {
      // ignore
    }
    return () => {
      active = false;
      listeners.delete(handler);
      try {
        target?.removeEventListener?.('storage', onStorage);
        target?.removeEventListener?.(ANALYTICS_CONSENT_EVENT, onLocalChange);
      } catch {
        // ignore
      }
    };
  }

  return { get, grant, deny, clear, subscribe };
}

/**
 * Follow client-side navigations. Next's App Router rewrites history without a
 * document load, so `pushState`/`replaceState` are observed alongside
 * `popstate`/`hashchange`.
 */
export function createBrowserRouterSource({ win = globalThis.window } = {}) {
  if (!win) {
    return { getPathname: () => '/', subscribe: () => () => {} };
  }

  function getPathname() {
    try {
      const pathname = win.location?.pathname;
      return typeof pathname === 'string' && pathname !== '' ? pathname : '/';
    } catch {
      return null;
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    const fire = () => {
      try {
        listener(getPathname());
      } catch {
        // ignore
      }
    };
    const history = win.history;
    const originalPush = history?.pushState;
    const originalReplace = history?.replaceState;
    const patch = (original) =>
      typeof original === 'function'
        ? function patchedHistoryMethod(...args) {
            const result = original.apply(this, args);
            fire();
            return result;
          }
        : original;
    if (typeof originalPush === 'function') history.pushState = patch(originalPush);
    if (typeof originalReplace === 'function') history.replaceState = patch(originalReplace);
    win.addEventListener?.('popstate', fire);
    win.addEventListener?.('hashchange', fire);
    return () => {
      if (typeof originalPush === 'function') history.pushState = originalPush;
      if (typeof originalReplace === 'function') history.replaceState = originalReplace;
      win.removeEventListener?.('popstate', fire);
      win.removeEventListener?.('hashchange', fire);
    };
  }

  return { getPathname, subscribe };
}

/**
 * Wire the browser entry to the controller. Called by
 * `src/instrumentation-client.ts` with the statically-read public env values,
 * so the same wiring is what tests exercise.
 */
export function mountBrowserReplay({ sdk, token, host, win = globalThis.window, consent = undefined, router = undefined } = {}) {
  const replay = createPostHogReplay({
    sdk,
    token,
    host,
    consent: consent ?? createConsentSource({ target: win ?? undefined }),
    router: router ?? createBrowserRouterSource({ win }),
  });
  replay.mount();
  return replay;
}
