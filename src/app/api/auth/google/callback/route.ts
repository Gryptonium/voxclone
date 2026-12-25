import {
  completeGoogleLogin,
  safeInternalNext,
  OAUTH_STATE_COOKIE,
} from '@/lib/oidc';
import { createSession, rotateCsrfToken } from '@/lib/auth';
import { ensureSubscription } from '@/lib/subscription';
import {
  resolveIdentityLogin,
  ensureGoogleAccount,
  linkIdentity,
  normalizeProviderEmail,
} from '@/lib/services/auth-identity';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { ApiError } from '@/lib/errors';
import { cookies } from 'next/headers';

export const runtime = 'nodejs';

/** Sanitized browser-facing redirect for an email collision (P2 policy). */
function collisionRedirect(email: string): string {
  return `/login?error=ACCOUNT_LINK_REQUIRED&email=${encodeURIComponent(email)}`;
}

/**
 * P5 — LINK-mode branch: attach the verified identity to the transaction's
 * server-bound user (the CURRENT authenticated session's user at link
 * start). Re-reads the user from the DB (revocation between start and
 * callback is denied), delegates every persistence rule to the P2
 * linkIdentity service, and changes NOTHING else about the account:
 * no subscription, no role, no User.email, no passwordHash. No second
 * session is created — the user's existing session stands.
 */
async function handleLinkMode(
  req: Request,
  claims: Awaited<ReturnType<typeof completeGoogleLogin>>['claims'],
  linkUserId: string
): Promise<string> {
  const current = await prisma.user.findUnique({ where: { id: linkUserId } });
  if (!current || current.deletedAt) {
    await audit({ userId: undefined, action: 'auth.google_link_denied_revoked', resourceType: 'user', req, metadata: { provider: 'google', mode: 'LINK' } });
    return `/settings?error=INVALID_CREDENTIALS`;
  }
  if (!claims.emailVerified) {
    await audit({ userId: current.id, action: 'auth.google_link_denied_unverified', resourceType: 'user', resourceId: current.id, req, metadata: { provider: 'google' } });
    return `/settings?error=GOOGLE_EMAIL_UNVERIFIED`;
  }

  const result = await linkIdentity({ id: current.id }, claims);
  if (result.outcome === 'conflict') {
    await audit({ userId: current.id, action: 'auth.google_link_conflict', resourceType: 'user', resourceId: current.id, req, metadata: { provider: 'google', reason: result.reason } });
    return `/settings?error=${result.reason === 'SUBJECT_TAKEN' ? 'GOOGLE_LINK_CONFLICT' : 'GOOGLE_PROVIDER_ALREADY_LINKED'}`;
  }

  const outcome = result.outcome === 'linked' ? 'auth.google_identity_linked' : 'auth.google_identity_relinked';
  await audit({ userId: current.id, action: outcome, resourceType: 'auth_identity', resourceId: result.identity.id, req, metadata: { provider: 'google', providerEmail: claims.providerEmail } });
  return `/settings?linked=google`;
}

/**
 * M19A — Google authorization callback (GET, only ever reached by Google's
 * redirect to the canonical, server-derived callback URL).
 *
 * Orchestration only: the OIDC trust gate (src/lib/oidc.ts) verifies the
 * identity; P2's auth-identity service owns all persistence policy
 * (returning/revoked/first-time/collision). The transaction cookie is
 * cleared on EVERY handled outcome (one-time semantics) and the browser
 * only ever receives a sanitized redirect — never tokens, provider
 * payloads, or stack traces.
 */
export async function GET(req: Request) {
  const cookieStore = await cookies();

  const finish = (location: string): Response => {
    cookieStore.delete(OAUTH_STATE_COOKIE);
    return new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store' } });
  };

  try {
    const { claims, transaction } = await completeGoogleLogin(req);

    // P5 — LINK transactions attach the identity to the sealed, server-bound
    // user; no session is created or rotated (the user is already signed in).
    if (transaction.mode === 'LINK' && transaction.linkUserId) {
      const location = await handleLinkMode(req, claims, transaction.linkUserId);
      return finish(location);
    }

    const resolved = await resolveIdentityLogin(claims);
    if (resolved.outcome === 'authenticated') {
      const user = resolved.user;
      await ensureSubscription(user.id); // M19 self-healing (no-op when present)
      await createSession({ id: user.id, email: user.email, name: user.name });
      await rotateCsrfToken();
      await audit({ userId: user.id, action: 'auth.google_login', resourceType: 'user', resourceId: user.id, req });
      return finish(safeInternalNext(transaction.next));
    }

    if (resolved.outcome === 'account_revoked') {
      // Revocation is never bypassable; the identity row survives (P2).
      await audit({
        userId: undefined,
        action: 'auth.google_denied_revoked',
        resourceType: 'user',
        resourceId: undefined,
        req,
        metadata: { provider: 'google' },
      });
      // Generic, non-enumerating denial — identical surface to a bad login.
      return finish('/login?error=INVALID_CREDENTIALS');
    }

    // unknown_identity → first-time creation or collision (P2 policy).
    const result = await ensureGoogleAccount(claims);
    if (result.outcome === 'created') {
      const user = result.user;
      await createSession({ id: user.id, email: user.email, name: user.name });
      await rotateCsrfToken();
      await audit({ userId: user.id, action: 'auth.google_register', resourceType: 'user', resourceId: user.id, req });
      return finish(safeInternalNext(transaction.next));
    }
    if (result.outcome === 'email_exists') {
      // Structured, truthful, non-auto-linking (P3 §16).
      await audit({
        userId: undefined,
        action: 'auth.google_collision',
        resourceType: 'user',
        resourceId: undefined,
        req,
        metadata: { provider: 'google', email: result.email },
      });
      return finish(collisionRedirect(result.email));
    }
    if (result.outcome === 'email_unverified') {
      throw new ApiError(
        400,
        'GOOGLE_EMAIL_UNVERIFIED',
        'Your Google email is not verified, so VoxClone cannot sign you in. Verify it with Google and try again.'
      );
    }
    // SUBJECT_TAKEN (concurrent link) — generic sanitized failure.
    throw new ApiError(400, 'GOOGLE_TOKEN_INVALID', 'Google sign-in could not be completed. Please try again.');
  } catch (err) {
    const code = err instanceof ApiError ? err.code : 'GOOGLE_TOKEN_INVALID';
    cookieStore.delete(OAUTH_STATE_COOKIE);
    return new Response(null, {
      status: 303,
      headers: { Location: `/login?error=${encodeURIComponent(code)}`, 'Cache-Control': 'no-store' },
    });
  }
}
