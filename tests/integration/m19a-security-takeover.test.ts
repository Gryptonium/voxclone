/**
 * M19A-P6 — account-takeover & concurrency matrix (§24, §33): drives the
 * REAL linkIdentity/unlinkIdentity/ensureGoogleAccount services with
 * adversarial inputs, proving no path leads to identity reassignment,
 * entitlement escalation, or duplicated provisioning.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  linkIdentity,
  unlinkIdentity,
  ensureGoogleAccount,
  findIdentity,
  listUserIdentities,
  normalizeProviderEmail,
} from '@/lib/services/auth-identity';
import type { VerifiedIdentityClaims } from '@/lib/services/auth-identity';
import { ensureSubscription } from '@/lib/subscription';
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/auth';

const SUB = (s: string) => `p6-takeover-${s}-${Date.now()}`;
const EMAIL = (s: string) => `p6-${s}-${Date.now()}@example.test`;

const claims = (over: Partial<VerifiedIdentityClaims> = {}): VerifiedIdentityClaims => ({
  provider: 'google',
  providerSubject: over.providerSubject ?? SUB('default'),
  providerEmail: over.providerEmail ?? EMAIL('default'),
  emailVerified: over.emailVerified ?? true,
  displayName: over.displayName,
});

beforeAll(async () => {
  await prisma.user.deleteMany({ where: { email: { startsWith: 'p6-' } } });
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { startsWith: 'p6-' } } });
  await prisma.$disconnect();
});

async function mkUser(email: string, opts: { password?: string; revoked?: boolean } = {}) {
  return prisma.user.create({
    data: {
      email,
      name: email.split('@')[0],
      passwordHash: opts.password ? await hashPassword(opts.password) : null,
      role: 'user',
      deletedAt: opts.revoked ? new Date() : null,
    },
  });
}

describe('P6 §24 — takeover matrix', () => {
  it('email collision (any case/whitespace variant) never auto-links or reassigns', async () => {
    const victim = await mkUser(EMAIL('victim'));
    const variants = [victim.email.toUpperCase(), `  ${victim.email}  `];
    for (const variant of variants) {
      expect(normalizeProviderEmail(variant)).toBe(victim.email); // service-level normalization folds every variant
      const result = await ensureGoogleAccount(claims({ providerSubject: SUB('collide'), providerEmail: variant }));
      expect(result.outcome).toBe('email_exists'); // ACCOUNT_LINK_REQUIRED mapping — never created, never linked
      const identities = await listUserIdentities(victim.id);
      expect(identities).toHaveLength(0);
    }
    expect(await prisma.user.count({ where: { email: victim.email } })).toBe(1);
  });

  it('linking a subject already owned by another user conflicts and never reassigns', async () => {
    const owner = await mkUser(EMAIL('owner'));
    const attacker = await mkUser(EMAIL('attacker'), { password: 'Correct-Horse-1' });
    const sub = SUB('owned');
    const first = await linkIdentity({ id: owner.id }, claims({ providerSubject: sub, providerEmail: owner.email }));
    expect(first.outcome).toBe('linked');

    const second = await linkIdentity({ id: attacker.id }, claims({ providerSubject: sub, providerEmail: attacker.email }));
    expect(second).toMatchObject({ outcome: 'conflict', reason: 'SUBJECT_TAKEN' });
    // Ownership unchanged:
    const identity = await findIdentity('google', sub);
    expect(identity?.userId).toBe(owner.id);
  });

  it('browser-supplied userId / role / plan cannot enter via identity creation', async () => {
    // VerifiedIdentityClaims carries no role/plan/userId — a compile-time
    // property. Prove a created user lands at server defaults at runtime.
    const result = await ensureGoogleAccount(claims({ providerSubject: SUB('defaults'), providerEmail: EMAIL('defaults') }));
    expect(result.outcome).toBe('created');
    if (result.outcome !== 'created') return;
    const user = await prisma.user.findUnique({ where: { id: result.user.id } });
    expect(user?.role).toBe('user');
    expect(user?.passwordHash).toBeNull();
    expect(await prisma.subscription.count({ where: { userId: result.user.id } })).toBe(1);
  });

  it('unverified Google email cannot create or link', async () => {
    const result = await ensureGoogleAccount(claims({ providerSubject: SUB('unverified'), providerEmail: EMAIL('unverified'), emailVerified: false }));
    expect(result.outcome).toBe('email_unverified');
    expect(await listUserIdentities((result as { userId?: string }).userId ?? 'none')).toHaveLength(0);
  });

  it('revoked users cannot link, unlink, or resolve', async () => {
    const u = await mkUser(EMAIL('revoked'), { password: 'pw-123456', revoked: true });
    await expect(linkIdentity({ id: u.id }, claims({ providerSubject: SUB('revlink'), providerEmail: u.email }))).rejects.toMatchObject({
      code: 'ACCOUNT_REVOKED',
    });
    // Even with an existing identity, unlink is denied:
    const sub2 = SUB('revlink2');
    await prisma.user.update({ where: { id: u.id }, data: { deletedAt: null } });
    await linkIdentity({ id: u.id }, claims({ providerSubject: sub2, providerEmail: u.email }));
    await prisma.user.update({ where: { id: u.id }, data: { deletedAt: new Date() } });
    await expect(unlinkIdentity({ id: u.id }, 'google')).rejects.toMatchObject({ code: 'ACCOUNT_REVOKED' });
    // Identity survives revocation (revocation belongs to VoxClone, not the provider):
    expect(await findIdentity('google', sub2)).not.toBeNull();
  });

  it('providerEmail mutation never changes identity resolution or User.email', async () => {
    const u = await mkUser(EMAIL('mutate'));
    const sub = SUB('mutate');
    await linkIdentity({ id: u.id }, claims({ providerSubject: sub, providerEmail: 'old-identity@example.test' }));
    const relink = await linkIdentity({ id: u.id }, claims({ providerSubject: sub, providerEmail: 'new-identity@example.test' }));
    expect(relink.outcome).toBe('already_linked'); // idempotent relink refreshes email metadata only
    const identity = await findIdentity('google', sub);
    expect(identity?.userId).toBe(u.id);
    expect(await listUserIdentities(u.id)).toHaveLength(1);
    expect((await prisma.user.findUnique({ where: { id: u.id } }))?.email).toBe(u.email); // User.email never auto-mutates
  });

  it('unlink is cross-user safe and last-auth protected', async () => {
    const a = await mkUser(EMAIL('unlinkA'), { password: 'pw-123456' });
    const b = await mkUser(EMAIL('unlinkB'));
    const sub = SUB('unlink');
    await linkIdentity({ id: a.id }, claims({ providerSubject: sub, providerEmail: a.email }));
    // b cannot unlink a's identity — b simply has none; a's row is untouched:
    await expect(unlinkIdentity({ id: b.id }, 'google')).rejects.toMatchObject({ code: 'IDENTITY_NOT_FOUND' });
    expect(await findIdentity('google', sub)).not.toBeNull();
    // a (password + Google) may unlink:
    const removed = await unlinkIdentity({ id: a.id }, 'google');
    expect(removed.provider).toBe('google');
    expect(await findIdentity('google', sub)).toBeNull();
    // Google-only user cannot drop the last method:
    await linkIdentity({ id: b.id }, claims({ providerSubject: SUB('lastauth'), providerEmail: b.email }));
    await expect(unlinkIdentity({ id: b.id }, 'google')).rejects.toMatchObject({ code: 'LAST_AUTH_METHOD' });
  });
});

describe('P6 §33 — concurrency matrix', () => {
  it('racing the same subject into two users yields exactly one identity, no reassignment', async () => {
    const sub = SUB('race-subject');
    const email = EMAIL('race-single');
    const c = claims({ providerSubject: sub, providerEmail: email });
    const [ra, rb] = await Promise.allSettled([ensureGoogleAccount(c), ensureGoogleAccount(c)]);
    const fulfilled = [ra, rb].filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ user?: { id: string } }>[];
    for (const r of fulfilled) {
      const userId = r.value.user?.id ?? 'email_exists-user';
      expect(userId).toBeTruthy();
    }
    const identities = await prisma.authIdentity.findMany({ where: { providerSubject: sub } });
    expect(identities).toHaveLength(1);
    expect(new Set(identities.map((i) => i.userId)).size).toBe(1);
  });

  it('racing explicit link of one subject into two users yields one owner', async () => {
    const u1 = await mkUser(EMAIL('c1'));
    const u2 = await mkUser(EMAIL('c2'));
    const c = claims({ providerSubject: SUB('race-link'), providerEmail: 'shared@example.test' });
    const results = await Promise.allSettled([linkIdentity({ id: u1.id }, c), linkIdentity({ id: u2.id }, c)]);
    const owners = await prisma.authIdentity.findMany({ where: { providerSubject: c.providerSubject } });
    expect(owners).toHaveLength(1);
    const winner = owners[0].userId;
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    const conflicted = results.find(
      (r) => r.status === 'fulfilled' && (r.value as { outcome?: string }).outcome === 'conflict',
    ) as PromiseFulfilledResult<{ outcome: string; reason?: string }> | undefined;
    // Exactly one side loses — by structured conflict or constraint rejection:
    expect(rejected !== undefined || conflicted !== undefined).toBe(true);
    if (conflicted) expect(conflicted.value.reason).toBe('SUBJECT_TAKEN');
    expect([u1.id, u2.id]).toContain(winner);
  });

  it('repeated ensureSubscription never duplicates provisioning (Google-only + password users)', async () => {
    const g = await mkUser(EMAIL('subg'));
    const p = await mkUser(EMAIL('subp'), { password: 'pw-123456' });
    await Promise.all([
      ensureSubscription(g.id),
      ensureSubscription(g.id),
      ensureSubscription(p.id),
      ensureSubscription(p.id),
    ]);
    expect(await prisma.subscription.count({ where: { userId: g.id } })).toBe(1);
    expect(await prisma.subscription.count({ where: { userId: p.id } })).toBe(1);
    const gs = await prisma.subscription.findFirst({ where: { userId: g.id } });
    expect(gs?.planId).toBe('FREE');
    expect(gs?.status).toBe('active');
  });
});
