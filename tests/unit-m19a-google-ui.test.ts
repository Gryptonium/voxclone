/**
 * M19A-P4 — unit tests for the UI-layer modules beneath the Login/Register
 * Google integration (node env — this repo has no DOM test renderer; the
 * hook is a thin window wrapper around the pure function tested here, and
 * real rendering is proven by the Playwright happy path + browser walkthrough).
 *
 *   1. the error-copy map: every P3 sanitized code has truthful fixed copy
 *      (mission §11/§12), unknown codes fall back safely, and no message
 *      leaks secrets, tokens, or provider payloads;
 *   2. consumeOAuthErrorParams: extracts `error`/`email` from the query and
 *      cleans them afterwards (no refresh loops — mission §15);
 *   3. the shared button's start-URL construction: `next` is preserved only
 *      when safe and encoded; the P3 server remains the sole validator.
 */
import { describe, expect, it } from 'vitest';
import {
  FALLBACK_GOOGLE_ERROR,
  GOOGLE_ERROR_MESSAGES,
  consumeOAuthErrorParams,
} from '@/components/google-auth-error';
import { googleStartHref } from '@/components/google-auth-button';

const SECRET_MATERIALS = ['client_secret', 'secret', 'eyJ', 'access_token', 'id_token', 'code_verifier'];

function assertNoSensitiveMaterial(messages: string[]) {
  for (const msg of messages) {
    for (const material of SECRET_MATERIALS) {
      expect(msg.toLowerCase()).not.toContain(material.toLowerCase());
    }
  }
}

describe('M19A P4 error copy map (mission §11/§12)', () => {
  it('covers every sanitized P3 outcome code', () => {
    expect(Object.keys(GOOGLE_ERROR_MESSAGES).sort()).toEqual(
      [
        'ACCOUNT_LINK_REQUIRED',
        'AUTH_PROVIDER_UNAVAILABLE',
        'GOOGLE_CANCELLED',
        'GOOGLE_EMAIL_UNVERIFIED',
        'GOOGLE_STATE_INVALID',
        'GOOGLE_TOKEN_INVALID',
        'INVALID_CREDENTIALS',
      ].sort()
    );
  });

  it('CONFIGURATION UNAVAILABLE is truthful and non-leaking', () => {
    expect(GOOGLE_ERROR_MESSAGES.AUTH_PROVIDER_UNAVAILABLE).toMatch(/unavailable/i);
    expect(GOOGLE_ERROR_MESSAGES.AUTH_PROVIDER_UNAVAILABLE).not.toMatch(/credential|client|id|secret/i);
  });

  it('AUTHENTICATION CANCELLED/DENIED is truthful', () => {
    expect(GOOGLE_ERROR_MESSAGES.GOOGLE_CANCELLED).toMatch(/cancelled/i);
  });

  it('GENERIC PROVIDER/OAUTH FAILURE is the generic retry copy', () => {
    expect(GOOGLE_ERROR_MESSAGES.GOOGLE_TOKEN_INVALID).toMatch(/try again/i);
    expect(GOOGLE_ERROR_MESSAGES.GOOGLE_STATE_INVALID).toMatch(/try again|expired/i);
  });

  it('UNVERIFIED EMAIL tells the user exactly what is wrong', () => {
    expect(GOOGLE_ERROR_MESSAGES.GOOGLE_EMAIL_UNVERIFIED).toMatch(/verified email/i);
  });

  it('ACCOUNT_LINK_REQUIRED never claims linking happened and directs to Settings', () => {
    const msg = GOOGLE_ERROR_MESSAGES.ACCOUNT_LINK_REQUIRED;
    expect(msg).toMatch(/already uses this email/i);
    expect(msg).toMatch(/Sign in with your existing VoxClone account/i);
    expect(msg).toMatch(/Account Settings/i);
    expect(msg).not.toMatch(/linked|created|success/i);
  });

  it('REVOKED/generic access denial stays generic (no revocation internals)', () => {
    expect(GOOGLE_ERROR_MESSAGES.INVALID_CREDENTIALS).toMatch(/couldn.?t sign you in/i);
    expect(GOOGLE_ERROR_MESSAGES.INVALID_CREDENTIALS).not.toMatch(/revok|disabled|deleted/i);
  });

  it('no message contains secret or token material', () => {
    assertNoSensitiveMaterial([...Object.values(GOOGLE_ERROR_MESSAGES), FALLBACK_GOOGLE_ERROR]);
  });
});

describe('M19A P4 consumeOAuthErrorParams (mission §15)', () => {
  it('maps a known error code to its copy and drops error/email params', () => {
    const { message, cleanedSearch } = consumeOAuthErrorParams('?error=GOOGLE_CANCELLED&email=a%40b.test');
    expect(message).toBe(GOOGLE_ERROR_MESSAGES.GOOGLE_CANCELLED);
    expect(cleanedSearch).toBe('');
  });

  it('falls back safely for unknown codes and still cleans the URL', () => {
    const { message, cleanedSearch } = consumeOAuthErrorParams('?error=SOMETHING_ELSE');
    expect(message).toBe(FALLBACK_GOOGLE_ERROR);
    expect(message).toMatch(/try again/i);
    expect(cleanedSearch).toBe('');
  });

  it('returns null when no error param exists and keeps unrelated params', () => {
    const { message, cleanedSearch } = consumeOAuthErrorParams('?next=/studio');
    expect(message).toBeNull();
    expect(cleanedSearch).toBe('?next=%2Fstudio');
  });

  it('error/email are removed even alongside other params (no re-trigger on refresh)', () => {
    const { message, cleanedSearch } = consumeOAuthErrorParams('?error=GOOGLE_STATE_INVALID&next=/studio&keep=1');
    expect(message).toBe(GOOGLE_ERROR_MESSAGES.GOOGLE_STATE_INVALID);
    expect(cleanedSearch).not.toContain('error=');
    expect(cleanedSearch).toContain('next=%2Fstudio');
    expect(cleanedSearch).toContain('keep=1');
  });

  it('the ACCOUNT_LINK_REQUIRED page copy comes from the map, with the email preserved for context', () => {
    // The email param is metadata only — the map's message is fixed copy and
    // never interpolates the address (no reflection of account existence
    // beyond what Google already authenticated).
    const { message } = consumeOAuthErrorParams('?error=ACCOUNT_LINK_REQUIRED&email=taken%40example.com');
    expect(message).toBe(GOOGLE_ERROR_MESSAGES.ACCOUNT_LINK_REQUIRED);
    expect(message).not.toContain('taken@example.com');
  });
});

describe('M19A P4 start-URL construction (mission §8)', () => {
  it('preserves a safe internal destination, encoded', () => {
    expect(googleStartHref('/studio')).toBe('/api/auth/google/start?next=%2Fstudio');
    expect(googleStartHref(undefined)).toBe('/api/auth/google/start');
  });

  it('encodes destinations that contain query characters without trusting them', () => {
    // The client encodes; P3's safeInternalNext remains the sole authority —
    // malicious values are re-validated server-side (proven in P3 tests).
    const href = googleStartHref('/x?next=javascript:alert(1)');
    expect(href.startsWith('/api/auth/google/start?next=')).toBe(true);
    expect(href).not.toContain('javascript:alert(1)'); // percent-encoded
  });
});
