import { handle, json, created, requireAuthedRequest } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { listUserIdentities, unlinkIdentity, hasPassword } from '@/lib/services/auth-identity';
import { audit } from '@/lib/audit';

export const runtime = 'nodejs';

/**
 * M19A P5 — connected accounts surface.
 *
 * GET: the caller's auth methods for Settings. providerSubject is
 * deliberately NOT returned (no product need); providerEmail is a
 * display-only snapshot. `hasPassword` tells the UI whether the password
 * method exists (nullable-hash aware). No secrets, tokens, or transaction
 * internals are ever included.
 *
 * DELETE: unlink via the P2 centralized service — CSRF-protected,
 * DB-authoritative user re-read, LAST_AUTH_METHOD protection, revoked
 * users denied, cross-user unlink impossible (the provider is the only
 * input and the target is always looked up under the CALLER's id).
 */
export async function GET() {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const identities = await listUserIdentities(dbUser.id);
    return json({
      hasPassword: hasPassword(dbUser),
      identities: identities.map((i) => ({
        provider: i.provider,
        connected: true,
        providerEmail: i.providerEmail,
        linkedAt: i.createdAt,
      })),
    });
  });
}

export async function DELETE(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    const url = new URL(req.url);
    const provider = url.searchParams.get('provider') ?? '';
    if (provider !== 'google') {
      // Structured 404 for unknown/unlinked providers (idempotent-safe semantics).
      return new Response(JSON.stringify({ error: { code: 'IDENTITY_NOT_FOUND', message: 'No linked account for this provider.' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    const removed = await unlinkIdentity(dbUser, 'google');
    await audit({ userId: dbUser.id, action: 'auth.google_identity_unlinked', resourceType: 'auth_identity', resourceId: removed.id, req, metadata: { provider: 'google' } });
    return created({ unlinked: true, provider: 'google' });
  });
}
