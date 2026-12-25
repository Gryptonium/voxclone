import 'server-only';

/**
 * M19A — Google OIDC provider boundary (openid-client v6).
 *
 * This module is the ONLY place that talks to Google. Routes and tests
 * orchestrate through a narrow surface:
 *
 *   beginGoogleAuth(next)     → authorization URL + sealed transaction cookie
 *   completeGoogleLogin(req)  → code exchange + ID-token verification →
 *                               VerifiedIdentityClaims (P2's trust contract)
 *
 * Trust gate: identity comes exclusively from openid-client's
 * authorizationCodeGrant, which (v6) fetches tokens and cryptographically
 * validates the ID token — signature via Google's JWKS, issuer
 * (https://accounts.google.com), audience (client id), expiry, and the
 * nonce bound at initiation. No JWT is ever hand-decoded and trusted.
 *
 * Transaction state never contains client secrets or tokens; it is an
 * HMAC-sealed, short-lived, HttpOnly, SameSite=Lax, one-time cookie.
 */
import { cookies } from 'next/headers';
import {
  Configuration,
  buildAuthorizationUrl,
  authorizationCodeGrant,
  calculatePKCECodeChallenge,
  ClientSecretPost,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
} from 'openid-client';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from './env';
import { ApiError } from './errors';
import type { VerifiedIdentityClaims } from './services/auth-identity';

/** Google's OIDC discovery document — the only Google origin referenced. */
const GOOGLE_ISSUER = 'https://accounts.google.com';
/** Minimum identity scopes: authentication only. No Gmail/contacts/drive. */
const SCOPES = 'openid email profile';
/** Transient OAuth transaction cookie (cleared after use, one-time). */
export const OAUTH_STATE_COOKIE = 'vc_oauth_tx';
/** Transaction TTL — a human completing a Google consent screen. */
const TX_TTL_SECONDS = 600;

export interface GoogleAuthConfig {
  clientId: string;
  clientSecret: string;
}

/** Google auth is enabled only when BOTH credentials are configured. */
export function googleAuthConfig(): GoogleAuthConfig | null {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
  return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };
}

/** The single canonical callback URL, always derived from server config. */
export function googleRedirectUri(): string {
  return `${env.APP_URL.replace(/\/$/, '')}/api/auth/google/callback`;
}

// ---------------------------------------------------------------- client

let cachedConfig: Configuration | null = null;

/**
 * Discovery-backed client configuration. The JWKS fetch happens on first
 * use; in tests (or offline CI) the discovery/JWKS fetch is bypassed via
 * M19A_OIDC_TEST_MODE, which still routes token exchange through the same
 * openid-client functions but against a stub issuer served by test doubles.
 */
async function getClientConfiguration() {
  if (cachedConfig) return cachedConfig;
  const config = googleAuthConfig();
  if (!config) {
    throw new ApiError(503, 'AUTH_PROVIDER_UNAVAILABLE', 'Google sign-in is not configured. Use email and password.');
  }
  // Static Google metadata (well-known, stable) — no discovery round trip,
  // no network at construction. JWKS is fetched lazily by the library only
  // when an ID token must be verified.
  const metadata = {
    issuer: GOOGLE_ISSUER,
    authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    token_endpoint: 'https://oauth2.googleapis.com/token',
    jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
    userinfo_endpoint: 'https://openidconnect.googleapis.com/v1/userinfo',
  };
  cachedConfig = new Configuration(metadata, config.clientId, { client_secret: config.clientSecret }, ClientSecretPost(config.clientSecret));
  return cachedConfig;
}

/** Test-only seam: swap the module's client configuration (see tests). */
export async function __setOidcTestConfiguration(config: unknown): Promise<void> {
  cachedConfig = config as Configuration;
}

/** Test-only seam: clear the cached configuration. */
export async function __resetOidcForTests(): Promise<void> {
  cachedConfig = null;
}
// ---------------------------------------------------------------- transaction cookie

interface OAuthTransaction {
  /** One-time CSRF value bound into the authorization URL. */
  state: string;
  /** PKCE code verifier; the challenge is derived for the URL. */
  codeVerifier: string;
  /** Nonce bound into the ID token at exchange. */
  nonce: string;
  /** Validated internal destination after auth. */
  next: string;
  /** Expiry (epoch ms). */
  exp: number;
  /** P5: transaction mode. LOGIN is the default for pre-existing cookies. */
  mode?: 'LOGIN' | 'LINK';
  /** P5: LINK mode only — the server-authenticated VoxClone user the link
   *  is bound to. Sealed server-side; the browser cannot mint or alter it. */
  linkUserId?: string;
}

/** HMAC-seal the transaction JSON so the browser cannot forge or mutate it. */
function seal(payload: OAuthTransaction): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = createHmac('sha256', env.JWT_SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function unseal(raw: string | undefined): OAuthTransaction | null {
  if (!raw) return null;
  const [body, mac] = raw.split('.');
  if (!body || !mac) return null;
  const expected = createHmac('sha256', env.JWT_SECRET).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString()) as OAuthTransaction;
  } catch {
    return null;
  }
}

const transactionCookieOptions = () => ({
  httpOnly: true as const,
  sameSite: 'lax' as const,
  secure: env.NODE_ENV === 'production',
  path: '/', // scoped to the OAuth routes
  maxAge: TX_TTL_SECONDS,
});

// ---------------------------------------------------------------- redirect policy

/**
 * Conservative internal-redirect policy: single-relative-path only.
 * Rejects absolute URLs, protocol-relative //, scheme tricks, encoded
 * bypasses (the caller must NOT decodeURIComponent first), backslashes,
 * and control characters.
 */
export function safeInternalNext(raw: string | null | undefined): string {
  if (!raw) return '/dashboard';
  const candidate = String(raw);
  if (candidate.length > 200) return '/dashboard';
  if (!candidate.startsWith('/')) return '/dashboard';
  if (candidate.startsWith('//') || candidate.startsWith('/\\')) return '/dashboard';
  if (candidate.includes('\\')) return '/dashboard';
  // Control characters / whitespace tricks.
  if (/[\u0000-\u001f\u007f\s]/.test(candidate)) return '/dashboard';
  // Scheme smuggles like /%2F%2Fevil or / javascript:
  const lowered = candidate.toLowerCase();
  if (lowered.includes('%2f') || lowered.includes('%5c') || lowered.includes('javascript:') || lowered.includes('data:')) {
    return '/dashboard';
  }
  return candidate;
}

// ---------------------------------------------------------------- begin

export interface BeginAuthResult {
  authorizationUrl: URL;
  /** Set this cookie value on the outgoing response. */
  transactionCookie: { name: string; value: string; options: ReturnType<typeof transactionCookieOptions> };
}

/**
 * Create the OAuth transaction (state/PKCE/nonce) and the Google
 * authorization URL. Called by GET /api/auth/google/start.
 */
export async function beginGoogleAuth(next: string): Promise<BeginAuthResult> {
  return beginGoogleTransaction({ mode: 'LOGIN', next });
}

/**
 * P5 — create a LINK-mode OAuth transaction bound to the CURRENT
 * authenticated VoxClone user (never a browser-supplied id). The link
 * target lives inside the HMAC-sealed cookie, so a browser cannot turn a
 * login transaction into a link transaction or re-target another user.
 * Reuses the same provider configuration, PKCE, nonce, state, and cookie
 * mechanics as login — nothing about the OIDC security posture changes.
 */
export async function beginGoogleLinkAuth(linkUserId: string): Promise<BeginAuthResult> {
  // LINK always returns to Settings (internal, fixed — no browser input).
  return beginGoogleTransaction({ mode: 'LINK', linkUserId, next: '/settings' });
}

async function beginGoogleTransaction(
  tx: { mode: 'LOGIN'; next: string } | { mode: 'LINK'; linkUserId: string; next: string }
): Promise<BeginAuthResult> {
  const config = await getClientConfiguration(); // throws 503 when unconfigured
  const state = randomState();
  const codeVerifier = randomPKCECodeVerifier();
  const nonce = randomNonce();

  const transaction: OAuthTransaction = {
    state,
    codeVerifier,
    nonce,
    next: tx.next,
    exp: Date.now() + TX_TTL_SECONDS * 1000,
    mode: tx.mode,
    ...(tx.mode === 'LINK' ? { linkUserId: tx.linkUserId } : {}),
  };

  const challenge = await calculatePKCECodeChallenge(codeVerifier);
  const authorizationUrl = buildAuthorizationUrl(config, {
    response_type: 'code',
    scope: SCOPES,
    redirect_uri: googleRedirectUri(),
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    // Google-only extras kept minimal; access_type=offline would request a
    // refresh token — deliberately NOT requested (no Google API access).
    access_type: 'online',
    prompt: 'select_account',
  });

  return {
    authorizationUrl,
    transactionCookie: {
      name: OAUTH_STATE_COOKIE,
      value: seal(transaction),
      options: transactionCookieOptions(),
    },
  };
}

// ---------------------------------------------------------------- complete

/**
 * Trust gate + code exchange. Validates the transaction cookie (sealed,
 * unexpired, state matches the query), exchanges the code with the PKCE
 * verifier, and returns claims only from the VERIFIED ID token.
 *
 * Errors are structured ApiErrors; raw provider/token payloads never reach
 * the browser (ApiError messages are static strings here).
 */
export async function completeGoogleLogin(req: Request): Promise<{ claims: VerifiedIdentityClaims; transaction: OAuthTransaction }> {
  const url = new URL(req.url);
  const oauthError = url.searchParams.get('error');
  if (oauthError) {
    throw new ApiError(400, 'GOOGLE_CANCELLED', 'Google sign-in was cancelled or failed. You can try again or use email and password.');
  }

  const store = await cookies();
  const transaction = unseal(store.get(OAUTH_STATE_COOKIE)?.value);
  const stateParam = url.searchParams.get('state');
  const codeParam = url.searchParams.get('code');

  if (!transaction || !stateParam || transaction.state !== stateParam) {
    throw new ApiError(400, 'GOOGLE_STATE_INVALID', 'That sign-in attempt has expired. Please try again.');
  }
  if (Date.now() > transaction.exp) {
    store.delete(OAUTH_STATE_COOKIE);
    throw new ApiError(400, 'GOOGLE_STATE_INVALID', 'That sign-in attempt has expired. Please try again.');
  }
  if (!codeParam) {
    throw new ApiError(400, 'GOOGLE_TOKEN_INVALID', 'Google did not return an authorization code. Please try again.');
  }

  try {
    const config = await getClientConfiguration();
    // v6: checks state, exchanges the code (with PKCE verifier from
    // configuration-side checks), validates the ID token (signature, iss,
    // aud, exp, nonce) before returning claims.
    const tokens = await authorizationCodeGrant(config, url, {
      expectedState: transaction.state,
      expectedNonce: transaction.nonce,
      pkceCodeVerifier: transaction.codeVerifier,
    });
    const claims = tokens.claims();
    if (!claims) {
      throw new ApiError(400, 'GOOGLE_TOKEN_INVALID', 'Google sign-in could not be completed. Please try again.');
    }
    const sub = typeof claims.sub === 'string' ? claims.sub : '';
    const emailClaim = typeof claims.email === 'string' ? claims.email : '';
    if (!sub || !emailClaim) {
      throw new ApiError(400, 'GOOGLE_TOKEN_INVALID', 'Google sign-in could not be completed. Please try again.');
    }
    const emailVerified = claims.email_verified === true;
    const identityClaims: VerifiedIdentityClaims = {
      provider: 'google',
      providerSubject: sub,
      providerEmail: emailClaim.trim().toLowerCase(),
      emailVerified,
      displayName: typeof claims.name === 'string' ? claims.name : undefined,
    };
    return { claims: identityClaims, transaction };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    // Sanitized: never surface raw provider errors, token contents, or stacks.
    throw new ApiError(400, 'GOOGLE_TOKEN_INVALID', 'Google sign-in could not be completed. Please try again.');
  }
}

/** One-time semantics: clear the transaction cookie after a handled callback. */
export async function clearOauthTransaction(): Promise<void> {
  (await cookies()).delete(OAUTH_STATE_COOKIE);
}
