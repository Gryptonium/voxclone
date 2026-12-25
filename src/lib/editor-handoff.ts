/**
 * Director → Editor handoff contract (P1 recovery).
 *
 * The Director completion card links to /editor/new with the assembled
 * narration's SIGNED /api/storage URL in the `audio` parameter. The literal
 * /editor/new route validates that the URL targets the private-audio delivery
 * endpoint and nothing else — the signed token itself (HMAC over key + user +
 * expiry, verified server-side by /api/storage) remains the security
 * boundary, so a tampered, foreign, or expired URL fails there with 403/404
 * instead of leaking any local file access.
 */

const ALLOWED_AUDIO_PATHS = new Set(['/api/storage']);

export interface HandoffParams {
  audio: URL;
}

/**
 * Parse the `audio` handoff parameter from a /editor/new URL.
 * Returns null when the parameter is missing or does not point at the
 * supported private-audio endpoint (same-origin path only, query allowed for
 * the signed token). No arbitrary file/URL access — anything unexpected is
 * rejected.
 */
export function parseEditorHandoffParams(
  searchParams: URLSearchParams
): { ok: true; value: HandoffParams } | { ok: false; reason: 'missing' | 'invalid' } {
  const raw = searchParams.get('audio');
  if (!raw) return { ok: false, reason: 'missing' };

  // Accept only same-origin paths like /api/storage?k=…&uid=…&exp=…&sig=…
  // (allowRelative as produced by buildSignedUrl). Anything with a scheme,
  // protocol-relative `//`, or an unexpected path is invalid.
  let parsed: URL | null = null;
  if (raw.startsWith('/')) {
    try {
      parsed = new URL(raw, 'http://local'); // base only to satisfy the URL ctor
    } catch {
      parsed = null;
    }
  }
  if (!parsed || parsed.protocol !== 'http:') {
    return { ok: false, reason: 'invalid' };
  }

  if (!ALLOWED_AUDIO_PATHS.has(parsed.pathname)) {
    return { ok: false, reason: 'invalid' }
  }

  // Must carry a signed token (all four params present). This is a shape
  // check only; authenticity/expiry/ownership are enforced by /api/storage.
  const k = parsed.searchParams.get('k');
  const uid = parsed.searchParams.get('uid');
  const exp = parsed.searchParams.get('exp');
  const sig = signedTokenShape(parsed.searchParams.get('sig'));
  if (!k || !uid || !exp || !sig) {
    return { ok: false, reason: 'invalid' };
  }

  return { ok: true, value: { audio: parsed } };
}

/** Signed tokens are lowercase hex HMAC-SHA256 strings (64 chars). */
export function signedTokenShape(sig: string | null): string | null {
  return sig && /^[0-9a-f]{64}$/.test(sig) ? sig : null;
}

/** The audio URL passed through, for fetch(credentials: same-origin). */
export function audioUrlPath(audio: URL): string {
  return `${audio.pathname}${audio.search}`;
}
