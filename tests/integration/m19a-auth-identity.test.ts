/**
 * M19A-P2 — auth-identity domain service.
 *
 * Covers the persistence rules later OAuth passes will orchestrate: identity
 * keyed on (provider, providerSubject) never email, explicit-linking
 * conflicts, unlink-last-auth safety, revoked-user behavior, Google-only
 * account creation (nullable passwordHash, default role), and M19
 * provisioning integrity (FREE/ACTIVE exactly once, self-healing).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from './helpers';
import {
  canUnlink,
  displayNameFromClaims,
  ensureGoogleAccount,
  findIdentity,
  linkIdentity,
  listUserIdentities,
  normalizeProviderEmail,
  resolveIdentityLogin,
  unlinkIdentity,
  type VerifiedIdentityClaims,
} from '@/lib/services/auth-identity';
import { ensureSubscription, getUsageSummary } from '@/lib/subscription';
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/auth';

beforeEach(async () => {
  await resetDb();
});

const claims = (over: Partial<VerifiedIdentityClaims> = {}): VerifiedIdentityClaims => ({
  provider: 'google',
  providerSubject: over.providerSubject ?? 'sub-abc123',
  providerEmail: over.providerEmail ?? 'g.user@example.com',
  emailVerified: over.emailVerified ?? true,
  displayName: over.displayName,
});

const createPasswordUser = (email: string) =>
  hashPassword('password-1234').then((passwordHash) =>
    prisma.user.create({ data: { email, name: 'PW User', passwordHash } })
  );

describe('M19A identity constraints (database level)', () => {
  it('rejects one provider subject belonging to two users (P2002 on provider+subject)', async () => {
    const u1 = await prisma.user.create({ data: { email: 'a@test.dev', name: 'A', passwordHash: null } });
    const u2 = await prisma.user.create({ data: { email: 'b@test.dev', name: 'B', passwordHash: null } });
    await prisma.authIdentity.create({
      data: { userId: u1.id, provider: 'google', providerSubject: 'sub-shared', providerEmail: 'a@test.dev' },
    });
    await expect(
      prisma.authIdentity.create({
        data: { userId: u2.id, provider: 'google', providerSubject: 'sub-shared', providerEmail: 'b@test.dev' },
      })
    ).rejects.toThrow();
  });

  it('rejects a second google identity for the same user (P2002 on user+provider)', async () => {
    const u1 = await prisma.user.create({ data: { email: 'c@test.dev', name: 'C', passwordHash: null } });
    await prisma.authIdentity.create({
      data: { userId: u1.id, provider: 'google', providerSubject: 'sub-one', providerEmail: 'c@test.dev' },
    });
    await expect(
      prisma.authIdentity.create({
        data: { userId: u1.id, provider: 'google', providerSubject: 'sub-two', providerEmail: 'c@test.dev' },
      })
    ).rejects.toThrow();
  });
});

describe('M19A explicit linking rules', () => {
  it('links a subject to the current user and is idempotent (refreshes the email snapshot)', async () => {
    const user = await createPasswordUser('linker@test.dev');
    const first = await linkIdentity(user, claims({ providerEmail: 'g.user@example.com' }));
    expect(first.outcome).toBe('linked');
    const again = await linkIdentity(user, claims({ providerEmail: 'renamed@example.com' }));
    expect(again.outcome).toBe('already_linked');
    const identities = await listUserIdentities(user.id);
    expect(identities).toHaveLength(1);
    expect(identities[0].providerEmail).toBe('renamed@example.com');
  });

  it('conflicts when the subject belongs to a different user (SUBJECT_TAKEN)', async () => {
    const owner = await createPasswordUser('owner@test.dev');
    const attacker = await createPasswordUser('attacker@test.dev');
    await linkIdentity(owner, claims());
    const result = await linkIdentity(attacker, claims());
    expect(result).toEqual({ outcome: 'conflict', reason: 'SUBJECT_TAKEN' });
  });

  it('conflicts when the user already holds a different google subject (PROVIDER_ALREADY_LINKED)', async () => {
    const user = await createPasswordUser('twice@test.dev');
    await linkIdentity(user, claims({ providerSubject: 'sub-a' }));
    const result = await linkIdentity(user, claims({ providerSubject: 'sub-b' }));
    expect(result).toEqual({ outcome: 'conflict', reason: 'PROVIDER_ALREADY_LINKED' });
  });

  it('denies linking for a revoked user', async () => {
    const user = await createPasswordUser('revoked-link@test.dev');
    await prisma.user.update({ where: { id: user.id }, data: { deletedAt: new Date() } });
    await expect(linkIdentity(user, claims())).rejects.toMatchObject({ code: 'ACCOUNT_REVOKED' });
  });
});

describe('M19A unlink safety (last-auth-method rule)', () => {
  it('a password user with a google identity may unlink it', async () => {
    const user = await createPasswordUser('unlink-ok@test.dev');
    await linkIdentity(user, claims());
    expect(canUnlink(user, await listUserIdentities(user.id), 'google')).toBe(true);
    await unlinkIdentity(user, 'google');
    expect(await listUserIdentities(user.id)).toHaveLength(0);
  });

  it('a google-only user cannot unlink their last authentication method', async () => {
    const result = await ensureGoogleAccount(claims({ providerEmail: 'orphan@example.com' }));
    if (result.outcome !== 'created') throw new Error('expected created');
    const identities = await listUserIdentities(result.user.id);
    expect(canUnlink(result.user, identities, 'google')).toBe(false);
    await expect(unlinkIdentity(result.user, 'google')).rejects.toMatchObject({ code: 'LAST_AUTH_METHOD' });
    // The identity survives the denied unlink.
    expect(await findIdentity('google', 'sub-abc123')).not.toBeNull();
  });

  it('returns IDENTITY_NOT_FOUND when nothing is linked', async () => {
    const user = await createPasswordUser('nothing@test.dev');
    await expect(unlinkIdentity(user, 'google')).rejects.toMatchObject({ code: 'IDENTITY_NOT_FOUND' });
  });
});

describe('M19A identity login resolution', () => {
  it('resolves a returning identity to the same user — providerEmail changes never re-point it', async () => {
    const result = await ensureGoogleAccount(claims());
    if (result.outcome !== 'created') throw new Error('expected created');

    const first = await resolveIdentityLogin(claims());
    expect(first.outcome).toBe('authenticated');
    if (first.outcome !== 'authenticated') return;
    expect(first.user.id).toBe(result.user.id);

    // Provider-side email change: the identity row's snapshot updates, but
    // resolution still keys on the subject — the same user logs in.
    await prisma.authIdentity.update({
      where: { id: result.identity.id },
      data: { providerEmail: 'moved@example.com' },
    });
    const second = await resolveIdentityLogin(claims({ providerEmail: 'moved@example.com' }));
    expect(second.outcome).toBe('authenticated');
    if (second.outcome !== 'authenticated') return;
    expect(second.user.id).toBe(result.user.id);
  });

  it('never matches on email — a different subject with a known email is unknown', async () => {
    await ensureGoogleAccount(claims());
    const result = await resolveIdentityLogin(claims({ providerSubject: 'sub-other' }));
    expect(result.outcome).toBe('unknown_identity');
  });

  it('reports unknown_identity for an unseen subject', async () => {
    expect(await resolveIdentityLogin(claims({ providerSubject: 'ghost' }))).toEqual({ outcome: 'unknown_identity' });
  });

  it('a revoked user resolves to account_revoked and can never authenticate via identity', async () => {
    const result = await ensureGoogleAccount(claims({ providerEmail: 'revoked-g@example.com' }));
    if (result.outcome !== 'created') throw new Error('expected created');
    await prisma.user.update({ where: { id: result.user.id }, data: { deletedAt: new Date() } });
    expect(await resolveIdentityLogin(claims({ providerEmail: 'revoked-g@example.com' }))).toEqual({
      outcome: 'account_revoked',
    });
  });
});

describe('M19A google-only account creation', () => {
  it('creates one user with null passwordHash, one identity, default role, FREE/ACTIVE once', async () => {
    const result = await ensureGoogleAccount(claims());
    expect(result.outcome).toBe('created');
    if (result.outcome !== 'created') return;

    expect(result.user.passwordHash).toBeNull();
    expect(result.user.role).toBe('user');
    expect(result.identity.provider).toBe('google');
    expect(result.identity.providerSubject).toBe('sub-abc123');

    const subs = await prisma.subscription.findMany({ where: { userId: result.user.id } });
    expect(subs).toHaveLength(1);
    expect(subs[0].planId).toBe('FREE');
    expect(subs[0].status).toBe('active');

    const summary = await getUsageSummary(result.user.id);
    expect(summary.planId).toBe('FREE');
    expect(summary.remainingCredits).toBe(600);
    expect(summary.voices.limit).toBe(1);
  });

  it('repeated provisioning calls never create a duplicate subscription', async () => {
    const result = await ensureGoogleAccount(claims({ providerEmail: 'idem@example.com' }));
    if (result.outcome !== 'created') throw new Error('expected created');
    await ensureSubscription(result.user.id);
    await ensureSubscription(result.user.id);
    expect(await prisma.subscription.count({ where: { userId: result.user.id } })).toBe(1);
  });

  it('recovers when provisioning was lost before first use (self-healing M19 semantics)', async () => {
    const result = await ensureGoogleAccount(claims({ providerEmail: 'heal@example.com' }));
    if (result.outcome !== 'created') throw new Error('expected created');
    await prisma.subscription.deleteMany({ where: { userId: result.user.id } });
    const summary = await getUsageSummary(result.user.id);
    expect(summary.planId).toBe('FREE');
    expect(summary.status).toBe('active');
    expect(await prisma.subscription.count({ where: { userId: result.user.id } })).toBe(1);
  });

  it('an unverified provider email creates no account (OQ-3)', async () => {
    const result = await ensureGoogleAccount(claims({ emailVerified: false }));
    expect(result.outcome).toBe('email_unverified');
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.authIdentity.count()).toBe(0);
  });

  it('an existing VoxClone email is never auto-linked or duplicated (ACCOUNT_LINK_REQUIRED foundation)', async () => {
    await createPasswordUser('taken@example.com');
    const result = await ensureGoogleAccount(claims({ providerEmail: 'taken@example.com' }));
    expect(result.outcome).toBe('email_exists');
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.authIdentity.count()).toBe(0);
  });

  it('a domain-looking or admin-looking identity cannot self-escalate role (mission §17)', async () => {
    const result = await ensureGoogleAccount(
      claims({ providerEmail: 'admin@voxclone.example.com', displayName: 'VoxClone Admin' })
    );
    if (result.outcome !== 'created') throw new Error('expected created');
    expect(result.user.role).toBe('user');
    const summary = await getUsageSummary(result.user.id);
    expect(summary.planId).toBe('FREE');
  });

  it('the same subject arriving again is a conflict, never a second user', async () => {
    await ensureGoogleAccount(claims({ providerEmail: 'first@example.com' }));
    const result = await ensureGoogleAccount(claims({ providerEmail: 'second@example.com' }));
    expect(result).toEqual({ outcome: 'conflict', reason: 'SUBJECT_TAKEN' });
    expect(await prisma.user.count()).toBe(1);
  });
});

describe('M19A display-name policy (OQ-4 — display only, never identity)', () => {
  it('prefers the provider display name, then the email local-part, then a neutral fallback', () => {
    expect(displayNameFromClaims(claims({ displayName: '  Ada   Lovelace ' }))).toBe('Ada Lovelace');
    expect(displayNameFromClaims(claims({ displayName: '' }), 'some.user@example.com')).toBe('some user');
    expect(displayNameFromClaims(claims({ displayName: '', providerEmail: '' }))).toBe('New User');
  });

  it('normalizes provider emails with the same rules as User.email', () => {
    expect(normalizeProviderEmail('  Person@EXAMPLE.com ')).toBe('person@example.com');
    expect(normalizeProviderEmail('not-an-email')).toBe('');
  });
});
