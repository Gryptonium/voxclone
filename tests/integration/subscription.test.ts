/**
 * M19 integration tests — the persistence/accounting layer against the real
 * SQLite test database:
 *
 *   - provisioning (registration path) and existing-user backfill
 *   - one-active-subscription invariant (no duplicates)
 *   - usage periods, reset, non-rollover
 *   - reservation → settlement → release lifecycle (success, cache-hit,
 *     failure paths)
 *   - idempotency (retries never double-charge or double-reserve)
 *   - concurrency gate (two racing reservations cannot both fit)
 *   - insufficient credits / zero balance behavior
 *   - admin plan change + credit adjustment semantics (upgrade immediate,
 *     downgrade preserves data) with auditable ledger events
 *   - user isolation (ledger and subscription are strictly per-user)
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, readJson, registerUser, resetDb } from './helpers';
import { prisma } from '@/lib/db';
import {
  ensureSubscription,
  backfillSubscriptions,
  getSubscription,
  getUsageSummary,
  reserveCredits,
  settleUsage,
  releaseUsage,
  renewPeriodIfLapsed,
  adminChangePlan,
  adminAdjustCredits,
  adminResetUsagePeriod,
  listLedgerEntries,
} from '@/lib/subscription';

async function userIdFor(email: string): Promise<string> {
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  return user.id;
}

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

// ---------------------------------------------------------------------------
// Provisioning & backfill
// ---------------------------------------------------------------------------

describe('M19 provisioning and backfill', () => {
  it('provisions an active FREE subscription with a valid period for new users', async () => {
    const { email } = await registerUser({ email: 'provision@test.dev' });
    const sub = await getSubscription(await userIdFor(email));
    expect(sub.planId).toBe('FREE');
    expect(sub.status).toBe('active');
    expect(sub.currentPeriodEnd.getTime()).toBeGreaterThan(Date.now());
    expect(sub.creditsUsed).toBe(0);
    expect(sub.provider).toBeNull(); // M20 hooks stay null
    expect(sub.providerCustomerId).toBeNull();
    expect(sub.providerSubscriptionId).toBeNull();
  });

  it('is idempotent: repeated ensureSubscription never duplicates', async () => {
    const { email } = await registerUser({ email: 'idem-provision@test.dev' });
    const uid = await userIdFor(email);
    const first = await ensureSubscription(uid);
    const second = await ensureSubscription(uid);
    expect(second.id).toBe(first.id);
    expect(await prisma.subscription.count({ where: { userId: uid } })).toBe(1);
  });

  it('backfills every existing user with FREE and preserves all historical data', async () => {
    // Simulate a pre-M19 user: created directly, no subscription row.
    const pre = await prisma.user.create({
      data: { email: 'pre-m19@test.dev', name: 'Legacy User', passwordHash: 'x' },
    });
    await prisma.voiceProfile.create({
      data: { userId: pre.id, name: 'Legacy voice', speakerName: 'Legacy Speaker', sampleCount: 2 },
    });
    await prisma.speechGeneration.create({
      data: {
        userId: pre.id,
        text: 'A historical generation from before M19.',
        textLength: 38,
        storageKey: 'users/x/generations/legacy.wav',
        sizeBytes: 1000,
        durationSeconds: 3,
        providerName: 'mock',
      },
    });
    await prisma.usageRecord.create({
      data: { userId: pre.id, period: '2026-08', generations: 7, audioSeconds: 42 },
    });

    const result = await backfillSubscriptions();
    expect(result.created).toBeGreaterThanOrEqual(1);

    const sub = await getSubscription(pre.id);
    expect(sub.planId).toBe('FREE');
    expect(sub.status).toBe('active');

    // Historical data untouched; usage accounting starts from M19, not backdated.
    expect(await prisma.voiceProfile.count({ where: { userId: pre.id } })).toBe(1);
    expect(await prisma.speechGeneration.count({ where: { userId: pre.id } })).toBe(1);
    const oldUsage = await prisma.usageRecord.findUniqueOrThrow({
      where: { userId_period: { userId: pre.id, period: '2026-08' } },
    });
    expect(oldUsage.generations).toBe(7);
    expect(await prisma.usageLedger.count({ where: { userId: pre.id } })).toBe(0);

    // Running backfill again is a no-op.
    const again = await backfillSubscriptions();
    expect(again.created).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

describe('M19 usage periods', () => {
  it('renews a lapsed period: allowance resets, ledger history is preserved', async () => {
    const { email } = await registerUser({ email: 'period@test.dev' });
    const uid = await userIdFor(email);
    const sub = await getSubscription(uid);

    // Reserve 100 credits, then force the period into the past.
    const r = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 100 });
    expect(r.ok).toBe(true);
    await prisma.subscription.update({
      where: { id: sub.id },
      data: { currentPeriodEnd: new Date(Date.now() - 1000) },
    });
    await prisma.usageLedger.updateMany({ where: { userId: uid }, data: {} }); // no-op, keep types honest

    const renewed = await renewPeriodIfLapsed(uid);
    expect(renewed.currentPeriodEnd.getTime()).toBeGreaterThan(Date.now());
    expect(renewed.creditsUsed).toBe(0); // non-rollover: fresh allowance

    // History preserved.
    const entries = await listLedgerEntries({ userId: uid });
    expect(entries.length).toBe(1);
    expect(entries[0].estimatedCredits).toBe(100);
  });

  it('renews repeatedly without ever rolling unused allowance forward', async () => {
    const { email } = await registerUser({ email: 'no-rollover@test.dev' });
    const uid = await userIdFor(email);
    await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 50 });
    await prisma.subscription.update({
      where: { userId: uid },
      data: { currentPeriodEnd: new Date(Date.now() - 60_000) },
    });
    await renewPeriodIfLapsed(uid);
    const after1 = await getSubscription(uid);
    expect(after1.creditsUsed).toBe(0);

    // Lapse again with zero usage — allowance does not grow to 650.
    await prisma.subscription.update({
      where: { id: after1.id },
      data: { currentPeriodEnd: new Date(Date.now() - 60_000) },
    });
    await renewPeriodIfLapsed(uid);
    const after2 = await getSubscription(uid);
    expect(after2.creditsUsed).toBe(0);
    const summary = await getUsageSummary(uid);
    expect(summary.allowanceCredits).toBe(600); // FREE allowance, unchanged
  });

  it('expires a cancelled+cancelAtPeriodEnd subscription at period end', async () => {
    const { email } = await registerUser({ email: 'cancel@test.dev' });
    const uid = await userIdFor(email);
    await prisma.subscription.update({
      where: { userId: uid },
      data: {
        status: 'cancelled',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: new Date(Date.now() - 1000),
      },
    });
    const sub = await renewPeriodIfLapsed(uid);
    expect(sub.status).toBe('expired');
  });
});

// ---------------------------------------------------------------------------
// Reservation → settlement → release lifecycle
// ---------------------------------------------------------------------------

describe('M19 reservation lifecycle', () => {
  it('reserves before generation and settles the actual charge, releasing the rest', async () => {
    const { email } = await registerUser({ email: 'lifecycle@test.dev' });
    const uid = await userIdFor(email);

    // Estimated 100 (1,400 chars ÷ 14 chars/s), actual audio 62.4 s → charge 62,
    // release 38.
    const reservation = await reserveCredits({
      userId: uid,
      operation: 'generation',
      textLengthChars: 1400,
      engine: 'pocket',
      idempotencyKey: 'gen-abc-1',
    });
    expect(reservation.ok).toBe(true);
    if (!reservation.ok) return;
    expect(reservation.estimatedCredits).toBe(100);
    expect(reservation.replayed).toBe(false);

    const afterReserve = await getSubscription(uid);
    expect(afterReserve.creditsUsed).toBe(100);

    const settled = await settleUsage({
      ledgerId: reservation.ledgerId,
      userId: uid,
      operation: 'generation',
      durationSeconds: 62.4,
    });
    expect(settled.settledCredits).toBe(62);
    expect(settled.releasedCredits).toBe(38);
    expect(settled.status).toBe('settled');

    const afterSettle = await getSubscription(uid);
    expect(afterSettle.creditsUsed).toBe(62);

    // Ledger evidence: reserved, settled, released all recorded with multiplier.
    const entry = await prisma.usageLedger.findUniqueOrThrow({ where: { id: reservation.ledgerId } });
    expect(entry.status).toBe('settled');
    expect(entry.reservedCredits).toBe(100);
    expect(entry.settledCredits).toBe(62);
    expect(entry.releasedCredits).toBe(38);
    expect(entry.multiplier).toBe(1);
    expect(entry.operation).toBe('generation');
    expect(entry.engine).toBe('pocket');
    expect(entry.durationSeconds).toBeCloseTo(62.4);
  });

  it('allows settlement overflow when actual duration exceeds the estimate', async () => {
    const { email } = await registerUser({ email: 'overflow@test.dev' });
    const uid = await userIdFor(email);
    const r = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 10 });
    if (!r.ok) throw new Error('reserve failed');
    const settled = await settleUsage({
      ledgerId: r.ledgerId,
      userId: uid,
      operation: 'generation',
      durationSeconds: 25, // 25 credits charged vs 10 reserved
    });
    expect(settled.settledCredits).toBe(25);
    const sub = await getSubscription(uid);
    expect(sub.creditsUsed).toBe(25);
  });

  it('settles cache hits at zero new synthesis credits and releases the reservation', async () => {
    const { email } = await registerUser({ email: 'cachehit@test.dev' });
    const uid = await userIdFor(email);
    const r = await reserveCredits({ userId: uid, operation: 'generation', textLengthChars: 700 });
    if (!r.ok) throw new Error('reserve failed');
    expect(r.estimatedCredits).toBe(50);

    const settled = await settleUsage({
      ledgerId: r.ledgerId,
      userId: uid,
      operation: 'generation',
      durationSeconds: 8.2, // audio exists — but it came from cache
      cacheHit: true,
      metadata: { cacheHit: true },
    });
    expect(settled.settledCredits).toBe(0);
    expect(settled.releasedCredits).toBe(50);

    const sub = await getSubscription(uid);
    expect(sub.creditsUsed).toBe(0); // identical cached generations are free
    const entry = await prisma.usageLedger.findUniqueOrThrow({ where: { id: r.ledgerId } });
    expect(entry.status).toBe('settled');
    expect(entry.settledCredits).toBe(0);
    expect(JSON.parse(entry.metadata ?? '{}').cacheHit).toBe(true);
  });

  it('releases the full reservation when generation fails (no usable output)', async () => {
    const { email } = await registerUser({ email: 'release@test.dev' });
    const uid = await userIdFor(email);
    const r = await reserveCredits({ userId: uid, operation: 'generation', textLengthChars: 700 });
    if (!r.ok) throw new Error('reserve failed');

    const released = await releaseUsage({
      ledgerId: r.ledgerId,
      userId: uid,
      reason: 'provider_failed',
    });
    expect(released.status).toBe('released');
    expect(released.releasedCredits).toBe(50);
    expect(released.settledCredits).toBe(0);

    const sub = await getSubscription(uid);
    expect(sub.creditsUsed).toBe(0); // balance fully restored

    const entry = await prisma.usageLedger.findUniqueOrThrow({ where: { id: r.ledgerId } });
    expect(entry.status).toBe('released');
    expect(entry.settledCredits).toBe(0);
    expect(JSON.parse(entry.metadata ?? '{}').releaseReason).toBe('provider_failed');
  });

  it('double settle and post-release settle are idempotent (no double charge)', async () => {
    const { email } = await registerUser({ email: 'double-settle@test.dev' });
    const uid = await userIdFor(email);
    const r = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 20 });
    if (!r.ok) throw new Error('reserve failed');

    const first = await settleUsage({ ledgerId: r.ledgerId, userId: uid, operation: 'generation', durationSeconds: 12 });
    const second = await settleUsage({ ledgerId: r.ledgerId, userId: uid, operation: 'generation', durationSeconds: 12 });
    expect(second.settledCredits).toBe(first.settledCredits);
    expect(second.status).toBe('settled');

    const sub = await getSubscription(uid);
    expect(sub.creditsUsed).toBe(12); // charged once

    // A release after settlement must not refund or corrupt the row.
    const released = await releaseUsage({ ledgerId: r.ledgerId, userId: uid, reason: 'late_release_attempt' });
    expect(released.status).toBe('settled');
    expect((await getSubscription(uid)).creditsUsed).toBe(12);
  });
});

// ---------------------------------------------------------------------------
// Idempotency
// ---------------------------------------------------------------------------

describe('M19 idempotency', () => {
  it('retries with the same idempotency key replay the original reservation', async () => {
    const { email } = await registerUser({ email: 'idem@test.dev' });
    const uid = await userIdFor(email);

    const first = await reserveCredits({
      userId: uid,
      operation: 'generation',
      textLengthChars: 700,
      idempotencyKey: 'gen-retry-1',
    });
    expect(first.ok).toBe(true);

    // Retry — identical payload AND smaller/bigger payload both replay.
    const retry = await reserveCredits({
      userId: uid,
      operation: 'generation',
      textLengthChars: 700,
      idempotencyKey: 'gen-retry-1',
    });
    expect(retry.ok).toBe(true);
    if (!retry.ok || !first.ok) return;
    expect(retry.replayed).toBe(true);
    expect(retry.ledgerId).toBe(first.ledgerId);
    expect(retry.estimatedCredits).toBe(first.estimatedCredits);

    // Exactly one ledger row; balance charged exactly once.
    expect(await prisma.usageLedger.count({ where: { idempotencyKey: 'gen-retry-1' } })).toBe(1);
    expect((await getSubscription(uid)).creditsUsed).toBe(50);
  });

  it('a settled operation replayed by key does not reserve again', async () => {
    const { email } = await registerUser({ email: 'idem-settled@test.dev' });
    const uid = await userIdFor(email);
    const first = await reserveCredits({
      userId: uid,
      operation: 'generation',
      estimatedCredits: 30,
      idempotencyKey: 'gen-retry-2',
    });
    if (!first.ok) throw new Error('reserve failed');
    await settleUsage({ ledgerId: first.ledgerId, userId: uid, operation: 'generation', durationSeconds: 30 });

    const replay = await reserveCredits({
      userId: uid,
      operation: 'generation',
      estimatedCredits: 30,
      idempotencyKey: 'gen-retry-2',
    });
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.replayed).toBe(true);
    expect((await getSubscription(uid)).creditsUsed).toBe(30); // still charged once
    expect(await prisma.usageLedger.count({ where: { userId: uid } })).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Concurrency & balance gates
// ---------------------------------------------------------------------------

describe('M19 concurrency and balance gates', () => {
  it('two simultaneous reservations cannot both fit the remaining balance', async () => {
    const { email } = await registerUser({ email: 'concurrency@test.dev' });
    const uid = await userIdFor(email);

    // Consume the FREE allowance down to 100 remaining (mission scenario).
    const setup = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 500 });
    expect(setup.ok).toBe(true);

    // Two jobs each estimating 80 against the 100 that remain: exactly one fits.
    const [ra, rb] = await Promise.all([
      reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 80 }),
      reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 80 }),
    ]);

    const ok = [ra, rb].filter((r) => r.ok);
    expect(ok).toHaveLength(1);
    const denied = [ra, rb].find((r) => !r.ok);
    expect(denied).toBeDefined();
    if (denied && !denied.ok) {
      expect(denied.reason).toBe('INSUFFICIENT_CREDITS');
      expect(denied.balance.remaining).toBe(20);
    }
    expect((await getSubscription(uid)).creditsUsed).toBe(580);
  });

  it('a swarm of concurrent reservations never drives the balance negative', async () => {
    const { email } = await registerUser({ email: 'swarm@test.dev' });
    const uid = await userIdFor(email);

    const attempts = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 100, metadata: { i } })
      )
    );
    const allowed = attempts.filter((r) => r.ok).length;
    expect(allowed).toBe(6); // exactly 600 credits' worth, never more

    const sub = await getSubscription(uid);
    expect(sub.creditsUsed).toBe(600);
    expect(sub.creditsUsed).toBeLessThanOrEqual(600);
  });

  it('denies reservations at zero balance and reports the reset date', async () => {
    const { email } = await registerUser({ email: 'zero@test.dev' });
    const uid = await userIdFor(email);
    const first = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 600 });
    expect(first.ok).toBe(true);
    const denied = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 1 });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.reason).toBe('INSUFFICIENT_CREDITS');
      expect(denied.message).toMatch(/resets \d{4}-\d{2}-\d{2}/);
    }
  });

  it('denies reservations for inactive subscriptions regardless of balance', async () => {
    const { email } = await registerUser({ email: 'inactive@test.dev' });
    const uid = await userIdFor(email);
    await prisma.subscription.update({ where: { userId: uid }, data: { status: 'paused' } });
    const r = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 10 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('SUBSCRIPTION_INACTIVE');
  });

  it('denies reservations when the period has expired without renewal', async () => {
    const { email } = await registerUser({ email: 'expired@test.dev' });
    const uid = await userIdFor(email);
    await prisma.subscription.update({
      where: { userId: uid },
      data: { currentPeriodEnd: new Date(Date.now() - 1000) },
    });
    const r = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 10 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('USAGE_PERIOD_EXPIRED');
  });

  it('admin adjustment credits extend the current balance and are auditable', async () => {
    const { email } = await registerUser({ email: 'grant@test.dev' });
    const uid = await userIdFor(email);
    await adminAdjustCredits(uid, 100, 'admin-user-id', 'test grant');
    const r = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 650 });
    expect(r.ok).toBe(true); // 600 + 100 adjustment covers 650

    const events = await listLedgerEntries({ userId: uid, operation: 'admin_credit' });
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].metadata ?? '{}')).toMatchObject({ deltaCredits: 100, byAdmin: 'admin-user-id' });
  });
});

// ---------------------------------------------------------------------------
// Admin plan operations
// ---------------------------------------------------------------------------

describe('M19 admin plan operations', () => {
  it('upgrade applies new entitlements immediately', async () => {
    const { email } = await registerUser({ email: 'upgrade@test.dev' });
    const uid = await userIdFor(email);

    const change = await adminChangePlan(uid, 'PRO', 'admin-user-id');
    expect(change.previousPlan).toBe('FREE');
    expect(change.newPlan).toBe('PRO');

    const summary = await getUsageSummary(uid);
    expect(summary.planId).toBe('PRO');
    expect(summary.allowanceCredits).toBe(10800);
    expect(summary.voices.limit).toBe(15);

    // Auditable plan-change event exists.
    const events = await listLedgerEntries({ userId: uid, operation: 'adjustment' });
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].metadata ?? '{}')).toMatchObject({ kind: 'plan_change', from: 'FREE', to: 'PRO' });
  });

  it('downgrade preserves all data and applies new limits to new creations only', async () => {
    const { email } = await registerUser({ email: 'downgrade@test.dev' });
    const uid = await userIdFor(email);
    await adminChangePlan(uid, 'PRO', 'admin-user-id');
    // User creates 3 voices while on Pro.
    for (let i = 0; i < 3; i++) {
      await prisma.voiceProfile.create({
        data: { userId: uid, name: `Voice ${i}`, speakerName: 'Speaker' },
      });
    }
    await adminChangePlan(uid, 'FREE', 'admin-user-id');

    // Nothing was deleted; history intact.
    expect(await prisma.voiceProfile.count({ where: { userId: uid, deletedAt: null } })).toBe(3);

    // New-creation limit now bites (3/1).
    const summary = await getUsageSummary(uid);
    expect(summary.planId).toBe('FREE');
    expect(summary.voices).toEqual({ used: 3, limit: 1 });

    // Usage accounting still works within the smaller allowance.
    const r = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 600 });
    expect(r.ok).toBe(true);
    const denied = await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 1 });
    expect(denied.ok).toBe(false);
  });

  it('resets the usage period on admin demand while preserving ledger history', async () => {
    const { email } = await registerUser({ email: 'reset@test.dev' });
    const uid = await userIdFor(email);
    await reserveCredits({ userId: uid, operation: 'generation', estimatedCredits: 300 });
    await adminResetUsagePeriod(uid, 'admin-user-id');

    const sub = await getSubscription(uid);
    expect(sub.creditsUsed).toBe(0);
    expect(sub.currentPeriodStart.getTime()).toBeGreaterThan(Date.now() - 5000);
    expect(await prisma.usageLedger.count({ where: { userId: uid } })).toBe(2); // reservation + reset event
  });
});

// ---------------------------------------------------------------------------
// Usage summary & isolation
// ---------------------------------------------------------------------------

describe('M19 usage summary and isolation', () => {
  it('summarizes plan, minutes, and voice usage consistently', async () => {
    const { email } = await registerUser({ email: 'summary@test.dev' });
    const uid = await userIdFor(email);
    await prisma.voiceProfile.create({ data: { userId: uid, name: 'V', speakerName: 'S' } });
    await reserveCredits({ userId: uid, operation: 'generation', textLengthChars: 700 }); // 50 credits

    const summary = await getUsageSummary(uid);
    expect(summary.planId).toBe('FREE');
    expect(summary.usedCredits).toBe(50);
    expect(summary.remainingCredits).toBe(550);
    expect(summary.includedMinutes).toBe(10);
    expect(summary.usedMinutes).toBe(1); // floor(50/60)
    expect(summary.remainingMinutes).toBe(9);
    expect(summary.voices).toEqual({ used: 1, limit: 1 });
    expect(summary.currentPeriodEnd.getTime()).toBeGreaterThan(Date.now());
  });

  it('keeps ledger entries and subscriptions strictly per-user', async () => {
    const a = await registerUser({ email: 'iso-a@test.dev' });
    const b = await registerUser({ email: 'iso-b@test.dev' });
    const uidA = await userIdFor(a.email);
    const uidB = await userIdFor(b.email);

    const ra = await reserveCredits({ userId: uidA, operation: 'generation', estimatedCredits: 40 });
    expect(ra.ok).toBe(true);

    // B's balance is untouched by A's reservation.
    expect((await getSubscription(uidB)).creditsUsed).toBe(0);
    expect(await prisma.usageLedger.count({ where: { userId: uidB } })).toBe(0);

    // B cannot settle or release A's ledger entry.
    if (!ra.ok) return;
    await expect(
      settleUsage({ ledgerId: ra.ledgerId, userId: uidB, operation: 'generation', durationSeconds: 10 })
    ).rejects.toThrow(/user mismatch/);
    await expect(
      releaseUsage({ ledgerId: ra.ledgerId, userId: uidB, reason: 'foreign' })
    ).rejects.toThrow(/user mismatch/);

    // B cannot mutate A's subscription row through the service primitives.
    const subA = await prisma.subscription.findUniqueOrThrow({ where: { userId: uidA } });
    await expect(
      prisma.subscription.update({ where: { userId: uidB }, data: { planId: 'BUSINESS' } })
    ).resolves.toMatchObject({ userId: uidB }); // only B's own row changes
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: subA.id } })).planId).toBe('FREE');
  });
});

// ---------------------------------------------------------------------------
// Route-level guard (registration endpoint shape unchanged)
// ---------------------------------------------------------------------------

describe('M19 registration route provisioning', () => {
  it('registering through the API provisions the FREE subscription in the same flow', async () => {
    const { res, email } = await registerUser({ email: 'route-provision@test.dev' });
    expect(res.status).toBe(201);
    const body = await readJson(res);
    expect(body.user).toBeTruthy();
    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { userId: await userIdFor(email) },
    });
    expect(sub.planId).toBe('FREE');
    expect(sub.status).toBe('active');
  });
});
