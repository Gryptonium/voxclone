import { handle, requireAuthedRequest } from '@/lib/api';
import { beginGoogleLinkAuth, googleAuthConfig } from '@/lib/oidc';
import { ApiError } from '@/lib/errors';

export const runtime = 'nodejs';

/**
 * M19A P5 — begin an explicit LINK-mode Google transaction.
 *
 * Authenticated + CSRF-protected (state-changing initiation for an already
 * signed-in user). The link target is the CURRENT authenticated VoxClone
 * user, sealed server-side into the transaction cookie — the browser cannot
 * supply or alter it. The callback consumes mode=LINK and never creates a
 * session. Unconfigured Google yields the same truthful 503 as login.
 */
export async function POST(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req); // session + CSRF + origin
    if (!googleAuthConfig()) {
      throw new ApiError(503, 'AUTH_PROVIDER_UNAVAILABLE', 'Google sign-in is not configured. Use email and password.');
    }
    const { authorizationUrl, transactionCookie } = await beginGoogleLinkAuth(dbUser.id);
    const store = await (await import('next/headers')).cookies();
    store.set(transactionCookie.name, transactionCookie.value, transactionCookie.options);
    return new Response(JSON.stringify({ authorizationUrl: authorizationUrl.href }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  });
}
