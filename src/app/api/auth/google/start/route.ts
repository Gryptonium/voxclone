import { handle } from '@/lib/api';
import { beginGoogleAuth, safeInternalNext, googleAuthConfig } from '@/lib/oidc';
import { ApiError } from '@/lib/errors';
import { cookies } from 'next/headers';

export const runtime = 'nodejs';

/**
 * M19A — Google authorization initiation (GET, browser-redirected by P4's
 * button; directly linkable for testing until then).
 *
 * CSRF note: this route intentionally uses no CSRF token. It is a GET that
 * performs no account change on its own — it only creates a short-lived,
 * HMAC-sealed transaction cookie and redirects to Google. The OAuth
 * transaction itself is protected by the one-time `state` value bound into
 * the sealed cookie and verified at the callback; an attacker cannot forge
 * the sealed transaction (HMAC under JWT_SECRET) nor complete the flow
 * without the PKCE verifier it holds.
 */
export async function GET(req: Request) {
  return handle(async () => {
    // Configuration gate at the HTTP boundary: an unconfigured deployment
    // receives a controlled, truthful 503 — never a crash or a 500.
    if (!googleAuthConfig()) {
      throw new ApiError(503, 'AUTH_PROVIDER_UNAVAILABLE', 'Google sign-in is not configured. Use email and password.');
    }
    const url = new URL(req.url);
    const next = safeInternalNext(url.searchParams.get('next'));
    const { authorizationUrl, transactionCookie } = await beginGoogleAuth(next);

    const store = await cookies();
    store.set(transactionCookie.name, transactionCookie.value, transactionCookie.options);

    return new Response(null, {
      status: 307,
      headers: { Location: authorizationUrl.href, 'Cache-Control': 'no-store' },
    });
  });
}
