import 'server-only';

/**
 * M19A — authentication identity domain service.
 *
 * Owns every persistence rule for external provider identities (Google
 * today) so future OAuth routes orchestrate but never implement identity
 * business logic. The permanent identity is (provider, providerSubject) —
 * the provider's stable subject id, e.g. Google's `sub` claim. Email is
 * metadata only and NEVER an identity or linking key.
 *
 * TRUST BOUNDARY: this module is server-internal. Its inputs represent
 * claims the SERVER has verified (in P3, after full OIDC ID-token
 * validation). No public endpoint may pass browser-supplied provider
 * claims here — the `Verified*` naming makes that contract explicit.
 *
 * Linking policy summary (P1 §11, OQ-2 settings-only explicit linking):
 *  - login resolution keys on provider+subject only;
 *  - an email collision with an existing account is NEVER sufficient to
 *    link or auto-create — the caller receives ACCOUNT_LINK_REQUIRED and
 *    explicit linking happens later from an authenticated session (P5);
 *  - unverified provider emails neither create nor link accounts (OQ-3);
 *  - role/admin status is never derived from provider data (§17);
 *  - a revoked user resolves to "no active user" and cannot link (§18).
 */
import { prisma } from '@/lib/db';
import { ensureSubscription } from '@/lib/subscription';
import { ApiError } from '@/lib/errors';
import type { AuthIdentity, User } from '@prisma/client';

/** Provider discriminator values (string columns per schema convention). */
export const AUTH_PROVIDERS = ['google'] as const;
export type AuthProvider = (typeof AUTH_PROVIDERS)[number];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Normalize a provider email with the SAME rules the Zod boundary applies to
 * User.email (validation.ts: `.trim().toLowerCase()`), plus a lightweight
 * shape check for defensive depth. Provider emails are snapshots, so an
 * unusable value is preserved as the empty string rather than thrown on.
 */
export function normalizeProviderEmail(email: string): string {
  return EMAIL_RE.test(email.trim().toLowerCase()) ? email.trim().toLowerCase() : '';
}

/** True when the provider has confirmed ownership of the email (Google's
 * `email_verified` claim). Required for account creation and linking (OQ-3). */
export function isVerifiedProviderEmail(claims: { emailVerified: boolean }): boolean {
  return claims.emailVerified === true;
}

/** Server-verified identity claims — P3 fills these only AFTER validating the
 * OIDC ID token (signature, issuer, audience, nonce, expiry). Never derived
 * from untrusted request input. */
export interface VerifiedIdentityClaims {
  provider: AuthProvider;
  /** The provider's stable subject id (Google `sub`). The identity key. */
  providerSubject: string;
  /** Provider email, already normalized via normalizeProviderEmail(). */
  providerEmail: string;
  /** Provider-confirmed email ownership (Google `email_verified`). */
  emailVerified: boolean;
  /** Display name from the provider (informational; never authorization). */
  displayName?: string;
}

// ---------------------------------------------------------------- lookups

/** Find an identity row by the permanent identity key. */
export function findIdentity(provider: AuthProvider, providerSubject: string): Promise<AuthIdentity | null> {
  return prisma.authIdentity.findUnique({
    where: { provider_providerSubject: { provider, providerSubject } },
  });
}

/** All provider identities attached to a user (settings display / unlink checks). */
export function listUserIdentities(userId: string): Promise<AuthIdentity[]> {
  return prisma.authIdentity.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
}

/** True when the user holds a password login (nullable-hash aware). */
export function hasPassword(user: Pick<User, 'passwordHash'>): boolean {
  return user.passwordHash !== null;
}

/**
 * Unlink safety (mission §19): an account must always keep at least one
 * usable authentication method. With one identity per provider enforced by
 * the schema, another method is either a remaining identity under a
 * DIFFERENT provider or a password.
 */
export function canUnlink(user: Pick<User, 'passwordHash'>, identities: AuthIdentity[], provider: AuthProvider): boolean {
  const otherProviderIdentity = identities.some((i) => i.provider !== provider);
  return otherProviderIdentity || hasPassword(user);
}

// ---------------------------------------------------------------- linking

export type LinkIdentityResult =
  | { outcome: 'linked'; identity: AuthIdentity }
  | { outcome: 'already_linked'; identity: AuthIdentity }
  | { outcome: 'conflict'; reason: 'SUBJECT_TAKEN' | 'PROVIDER_ALREADY_LINKED' };

/**
 * Attach a verified provider identity to the CURRENT authenticated user —
 * the explicit settings-only linking flow (OQ-2; P5 builds the routes/UI).
 * Structured conflicts, never silent email-based attachment:
 *  - SUBJECT_TAKEN: the subject belongs to a different user;
 *  - PROVIDER_ALREADY_LINKED: this user already holds an identity for the
 *    provider (one per provider by policy AND schema).
 * Idempotent: re-linking the exact same (user, provider, subject) is a safe
 * no-op that refreshes the email snapshot.
 * Revocation is verified against the CURRENT database row (never the
 * caller's snapshot) so a stale read can never bypass §18; the conflict
 * checks make the database-level constraints the single concurrency
 * authority.
 */
export async function linkIdentity(
  user: Pick<User, 'id'>,
  claims: VerifiedIdentityClaims
): Promise<LinkIdentityResult> {
  // DB-authoritative revocation check (mission §18): the caller's User
  // snapshot may be stale; only the current row decides.
  const current = await prisma.user.findUnique({ where: { id: user.id } });
  if (!current || current.deletedAt) throw new ApiError(403, 'ACCOUNT_REVOKED', 'This account has been revoked.');

  const existing = await findIdentity(claims.provider, claims.providerSubject);
  if (existing && existing.userId !== user.id) {
    return { outcome: 'conflict', reason: 'SUBJECT_TAKEN' };
  }
  if (!existing) {
    const own = await prisma.authIdentity.findUnique({
      where: { userId_provider: { userId: user.id, provider: claims.provider } },
    });
    if (own) return { outcome: 'conflict', reason: 'PROVIDER_ALREADY_LINKED' };
  }

  const identity = existing
    ? await prisma.authIdentity.update({
        where: { id: existing.id },
        data: { providerEmail: claims.providerEmail },
      })
    : await prisma.authIdentity.create({
        data: {
          userId: user.id,
          provider: claims.provider,
          providerSubject: claims.providerSubject,
          providerEmail: claims.providerEmail,
        },
      });
  return existing ? { outcome: 'already_linked', identity } : { outcome: 'linked', identity };
}

/**
 * Remove an identity, enforcing the last-auth-method rule (§19). Denials are
 * structured ApiErrors so the future P5 routes surface them unchanged.
 */
export async function unlinkIdentity(
  user: Pick<User, 'id'>,
  provider: AuthProvider
): Promise<AuthIdentity> {
  const current = await prisma.user.findUnique({ where: { id: user.id } });
  if (!current || current.deletedAt) throw new ApiError(403, 'ACCOUNT_REVOKED', 'This account has been revoked.');
  const identities = await listUserIdentities(user.id);
  const target = identities.find((i) => i.provider === provider);
  if (!target) throw new ApiError(404, 'IDENTITY_NOT_FOUND', 'No linked account for this provider.');
  if (!canUnlink(current, identities, provider)) {
    throw new ApiError(409, 'LAST_AUTH_METHOD', 'Set a password or link another account before removing this one.');
  }
  return prisma.authIdentity.delete({ where: { id: target.id } });
}

// ---------------------------------------------------------------- login resolution

export type ResolveIdentityResult =
  | { outcome: 'authenticated'; user: User }
  | { outcome: 'unknown_identity' }
  | { outcome: 'account_revoked' };

/**
 * Resolve a verified provider identity to its VoxClone user for login.
 * Revoked users resolve to `account_revoked` (never a session); the raw
 * identity row is preserved — revocation belongs to VoxClone, and the
 * subject can never be recycled into a second account by the unique
 * constraint. Identity keys on (provider, subject); email is never compared.
 */
export async function resolveIdentityLogin(claims: VerifiedIdentityClaims): Promise<ResolveIdentityResult> {
  const identity = await findIdentity(claims.provider, claims.providerSubject);
  if (!identity) return { outcome: 'unknown_identity' };
  const user = await prisma.user.findUnique({ where: { id: identity.userId } });
  if (!user) return { outcome: 'unknown_identity' };
  if (user.deletedAt) return { outcome: 'account_revoked' };
  return { outcome: 'authenticated', user };
}

// ---------------------------------------------------------------- account creation

/** Sanitize a provider display name for VoxClone's `name` column (OQ-4):
 * precedence is (1) usable Google display name, (2) safe fallback derived
 * from the email local-part, (3) neutral fallback. Never identity — never
 * consulted for authorization, linking, subscription, or entitlements. */
export function displayNameFromClaims(claims: VerifiedIdentityClaims, fallbackEmail?: string): string {
  const cleaned = (claims.displayName ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (cleaned.length >= 2) return cleaned;
  const local = (fallbackEmail ?? claims.providerEmail).split('@')[0]?.replace(/[._-]+/g, ' ').trim();
  if (local && local.length >= 2) return local.slice(0, 80);
  return 'New User';
}

export type EnsureGoogleAccountResult =
  | { outcome: 'created'; user: User; identity: AuthIdentity }
  | { outcome: 'email_exists'; email: string }
  | { outcome: 'email_unverified' }
  | { outcome: 'conflict'; reason: 'SUBJECT_TAKEN' };

/**
 * Create a Google-only VoxClone account from server-verified claims
 * (mission §15) — the internal foundation the P3 callback will call after
 * its verification gate. Atomicity mirrors the audited registration flow
 * (auth/register/route.ts): user+identity act as one unit (identity create
 * is the point of no return; the unique constraints make duplicate races
 * impossible), and FREE/ACTIVE provisioning follows via the SAME M19
 * `ensureSubscription` — idempotent, and lazily self-healing at every usage
 * entrypoint, so a crash before provisioning recovers on first use (tested).
 *
 * Policy encoded here:
 *  - unverified provider email → NO account (OQ-3);
 *  - an existing VoxClone user with the same normalized email →
 *    `email_exists` → the caller maps to ACCOUNT_LINK_REQUIRED; never a
 *    duplicate user, never auto-linking, no password involved (§14);
 *  - passwordHash stays null (Google-only account; OQ-1);
 *  - role defaults to 'user' from the schema — no provider claim can ever
 *    set it (§17);
 *  - no credits or plan beyond normal FREE provisioning (§16).
 */
export async function ensureGoogleAccount(claims: VerifiedIdentityClaims): Promise<EnsureGoogleAccountResult> {
  if (!isVerifiedProviderEmail(claims)) return { outcome: 'email_unverified' };

  // Defense-in-depth (P6): the service owns normalization — never trust the
  // caller to have lower-cased/trimmed the provider email. A case-variant
  // arriving here must hit the SAME user row, not fork a duplicate account.
  const email = normalizeProviderEmail(claims.providerEmail);
  if (!email) return { outcome: 'email_unverified' };

  const existingByEmail = await prisma.user.findUnique({ where: { email } });
  if (existingByEmail) return { outcome: 'email_exists', email };

  const existingIdentity = await findIdentity(claims.provider, claims.providerSubject);
  if (existingIdentity) return { outcome: 'conflict', reason: 'SUBJECT_TAKEN' };

  const user = await prisma.user.create({
    data: { email, name: displayNameFromClaims(claims, email), passwordHash: null },
  });
  const identity = await prisma.authIdentity.create({
    data: { userId: user.id, provider: claims.provider, providerSubject: claims.providerSubject, providerEmail: email },
  });
  await ensureSubscription(user.id);
  return { outcome: 'created', user, identity };
}

/** Low-level lookup used by tests and future diagnostics. */
export function findUserByEmail(email: string): Promise<User | null> {
  return prisma.user.findUnique({ where: { email: normalizeProviderEmail(email) } });
}
