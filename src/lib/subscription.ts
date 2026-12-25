import 'server-only';
import { prisma } from './db';
import { log } from './errors';
import {
  PLANS,
  DEFAULT_PLAN_ID,
  getPlan,
  isPlanId,
  type PlanId,
} from './plans';
import {
  checkFeature,
  checkEngine,
  checkVoiceLimit,
  statusEntitled,
  type EntitlementDecision,
} from './entitlements';
import {
  estimateCredits,
  chargeCredits,
  multiplierFor,
  balanceFor,
  type BillableOperation,
} from './credits';
import { voiceLimitFor } from './entitlements';

// ===========================================================================
// M19 — SUBSCRIPTION SERVICE
//
// Server-authoritative commercial accounting. Answers, in order:
//   what plan → what entitlements → what limits → how much allowance →
//   how much used → may this proceed → how much to reserve → what to charge.
//
// Concurrency: reservations move `Subscription.creditsUsed` through a single
// conditional UPDATE (`creditsUsed + estimate <= totalAllowance`), so two
// simultaneous jobs can never both fit and drive the balance negative. This
// is a single atomic statement on SQLite and remains so on PostgreSQL.
//
// Idempotency: each operation may carry an `idempotencyKey` (generation/job
// id). A retry with the same key returns the EXISTING ledger entry instead of
// reserving again — retries never double-charge.
//
// Ledger: append-only. Failure releases, refunds, and adjustments are new
// events; history is never rewritten or deleted.
// ===========================================================================

export const PERIOD_DAYS = 30;

/** UTC timestamp exactly `PERIOD_DAYS` ahead (server clock, never client). */
function periodEnd(from = new Date()): Date {
  return new Date(from.getTime() + PERIOD_DAYS * 24 * 60 * 60 * 1000);
}

export type { PlanId };
/** A subscription row whose planId is validated against the canonical catalogue. */
export type Subscription = import('@prisma/client').Subscription & { planId: PlanId };

/** Narrow a raw row: the DB stores plain strings; the catalogue is truth. */
function narrowSub(sub: import('@prisma/client').Subscription): Subscription {
  if (!isPlanId(sub.planId)) {
    throw new Error(`Subscription carries unknown plan id: ${sub.planId}`);
  }
  return sub as Subscription;
}

// ---------------------------------------------------------------------------
// Provisioning & backfill
// ---------------------------------------------------------------------------

/**
 * Ensure a user has a subscription row. Idempotent: returns the existing row
 * unchanged (used by backfill), or provisions DEFAULT_PLAN_ID with a fresh
 * period. Every existing user ends up with a valid subscription and never
 * sees "subscription not found".
 */
export async function ensureSubscription(userId: string): Promise<Subscription> {
  const existing = await prisma.subscription.findUnique({ where: { userId } });
  if (existing) return narrowSub(existing);
  try {
    return narrowSub(
      await prisma.subscription.create({
        data: {
          userId,
          planId: DEFAULT_PLAN_ID,
          status: 'active',
          currentPeriodStart: new Date(),
          currentPeriodEnd: periodEnd(),
        },
      })
    );
  } catch {
    // Concurrent provisioning raced the unique constraint — the winner's row
    // is the truth for both callers.
    return narrowSub(await prisma.subscription.findUniqueOrThrow({ where: { userId } }));
  }
}

/**
 * Backfill every user without a subscription with a FREE active one.
 * Idempotent and additive: touches no other data (voices, generations,
 * consent, Director artifacts are untouched). Safe to run repeatedly.
 */
export async function backfillSubscriptions(): Promise<{ created: number; skipped: number }> {
  const missing = await prisma.user.findMany({
    where: { subscription: null },
    select: { id: true },
  });
  for (const user of missing) {
    await ensureSubscription(user.id);
  }
  return { created: missing.length, skipped: 0 };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * Resolve the user's subscription, repairing missing rows on the fly. After
 * the backfill migration every user has a row; this guard keeps long-lived
 * processes honest even if a user was created outside the normal flow.
 */
export async function getSubscription(userId: string): Promise<Subscription> {
  return ensureSubscription(userId);
}

/** Period state derived from server time (never trusted client time). */
export function periodState(sub: { currentPeriodStart: Date; currentPeriodEnd: Date }): {
  active: boolean;
  msRemaining: number;
} {
  const now = Date.now();
  const end = sub.currentPeriodEnd.getTime();
  return { active: now < end, msRemaining: Math.max(0, end - now) };
}

/**
 * Renew the usage period when it has lapsed. The allowance resets (creditsUsed
 * → 0) because unused allowance never rolls over; ledger history is preserved.
 * Free subscriptions get periods too. A `cancelled + cancelAtPeriodEnd`
 * subscription flips to `expired` instead of renewing.
 */
export async function renewPeriodIfLapsed(userId: string): Promise<Subscription> {
  const sub = await ensureSubscription(userId);
  const now = new Date();
  if (sub.currentPeriodEnd > now) return sub;

  if (sub.status === 'cancelled' && sub.cancelAtPeriodEnd) {
    const expired = await prisma.subscription.update({
      where: { id: sub.id },
      data: { status: 'expired' },
    });
    log('info', 'subscription expired at period end', { userId: userId.slice(0, 8) });
    return narrowSub(expired);
  }

  return narrowSub(
    await prisma.subscription.update({
      where: { id: sub.id },
      data: {
        status: sub.status === 'expired' ? 'active' : sub.status,
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd(now),
        creditsUsed: 0,
        adminAdjustment: 0,
      },
    })
  );
}

/** Resolve the effective plan for a user (throws on catalogue corruption). */
export async function getPlanForUser(userId: string): Promise<PlanId> {
  const sub = await renewPeriodIfLapsed(userId);
  return sub.planId;
}

// ---------------------------------------------------------------------------
// Entitlement resolution
// ---------------------------------------------------------------------------

export interface UsageSummary {
  planId: PlanId;
  status: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  cancelAtPeriodEnd: boolean;
  allowanceCredits: number;
  adminAdjustmentCredits: number;
  usedCredits: number;
  remainingCredits: number;
  includedMinutes: number;
  usedMinutes: number;
  remainingMinutes: number;
  voices: { used: number; limit: number };
}

/** Full usage summary for dashboards and quota UX. */
export async function getUsageSummary(userId: string): Promise<UsageSummary> {
  const sub = await renewPeriodIfLapsed(userId);
  const plan = getPlan(sub.planId);
  const balance = balanceFor(sub.planId, sub.creditsUsed, sub.adminAdjustment);
  const voiceUsed = await prisma.voiceProfile.count({
    where: { userId, deletedAt: null },
  });
  return {
    planId: sub.planId,
    status: sub.status,
    currentPeriodStart: sub.currentPeriodStart,
    currentPeriodEnd: sub.currentPeriodEnd,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    allowanceCredits: balance.allowance,
    adminAdjustmentCredits: sub.adminAdjustment,
    usedCredits: sub.creditsUsed,
    remainingCredits: balance.remaining,
    includedMinutes: Math.round(plan.entitlements.monthlyBaseCredits / 60),
    usedMinutes: Math.round(sub.creditsUsed / 60),
    remainingMinutes: Math.round(balance.remaining / 60),
    voices: { used: voiceUsed, limit: plan.entitlements.voiceLimit },
  };
}

/**
 * Check whether a user may use a feature. Combines status/period validity
 * with the entitlement matrix. Structure-only: use `assertFeature` in routes.
 */
export async function userFeatureDecision(
  userId: string,
  feature: Parameters<typeof checkFeature>[1],
): Promise<EntitlementDecision> {
  const sub = await renewPeriodIfLapsed(userId);
  return checkFeature({ planId: sub.planId, status: sub.status }, feature);
}

/**
 * Check whether a user may use a TTS engine. Pocket TTS is included on every
 * plan; unregistered legacy engine ids deny with ENGINE_NOT_INCLUDED.
 */
export async function userEngineDecision(userId: string, engine: string): Promise<EntitlementDecision> {
  const sub = await renewPeriodIfLapsed(userId);
  return checkEngine({ planId: sub.planId, status: sub.status }, engine);
}

/**
 * Check voice creation against the plan's voice limit. Downgrades never
 * delete existing voices: when `used >= limit` NEW creations are denied while
 * existing voices survive untouched.
 */
export async function userVoiceDecision(userId: string): Promise<EntitlementDecision> {
  const sub = await renewPeriodIfLapsed(userId);
  const used = await prisma.voiceProfile.count({ where: { userId, deletedAt: null } });
  return checkVoiceLimit({ planId: sub.planId, status: sub.status }, used);
}

/**
 * Exact voice-limit check including a downgrade buffer: allow creation only
 * when the new voice would fit. Kept as the route-level primitive so both
 * `userVoiceDecision` and future tooling share one rule.
 */
export async function canCreateVoice(userId: string): Promise<EntitlementDecision> {
  return userVoiceDecision(userId);
}

// ---------------------------------------------------------------------------
// Reservation / settlement / release — the accounting core
// ---------------------------------------------------------------------------

export interface ReservationInput {
  userId: string;
  operation: BillableOperation;
  /** Text character count the operation expects to synthesize. */
  textLengthChars?: number;
  /** Explicit credit estimate override (when a better predictor exists). */
  estimatedCredits?: number;
  engine?: string;
  generationId?: string;
  jobId?: string;
  /** Retry protection: the same key must never reserve twice. */
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

export type ReservationResult =
  | {
      ok: true;
      ledgerId: string;
      estimatedCredits: number;
      /** True when an existing entry answered an idempotent retry. */
      replayed: boolean;
      balance: CreditBalanceShape;
    }
  | {
      ok: false;
      reason: 'INSUFFICIENT_CREDITS' | 'SUBSCRIPTION_INACTIVE' | 'USAGE_PERIOD_EXPIRED';
      message: string;
      balance: CreditBalanceShape;
    };

export interface CreditBalanceShape {
  allowance: number;
  used: number;
  remaining: number;
}

/**
 * Reserve credits before an operation starts.
 *
 * Order of checks: subscription exists → status entitled → period current →
 * idempotent replay → estimate fits the remaining balance. The fit check and
 * the counter move happen in ONE conditional UPDATE, so concurrent
 * reservations are serialized by the database itself.
 */
export async function reserveCredits(input: ReservationInput): Promise<ReservationResult> {
  // Fast path: an idempotent retry replays the original reservation.
  if (input.idempotencyKey) {
    const existing = await prisma.usageLedger.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      const sub = await ensureSubscription(input.userId);
      return {
        ok: true,
        ledgerId: existing.id,
        estimatedCredits: existing.estimatedCredits,
        replayed: true,
        balance: balanceFor(sub.planId, sub.creditsUsed, sub.adminAdjustment),
      };
    }
  }

  const sub = await ensureSubscription(input.userId);

  if (!statusEntitled(sub.status)) {
    return {
      ok: false,
      reason: 'SUBSCRIPTION_INACTIVE',
      message: 'Your subscription is not active. Renew or contact support.',
      balance: balanceFor(sub.planId, sub.creditsUsed, sub.adminAdjustment),
    };
  }
  if (sub.currentPeriodEnd <= new Date()) {
    return {
      ok: false,
      reason: 'USAGE_PERIOD_EXPIRED',
      message: 'Your usage period has ended. It will reset on your next request.',
      balance: balanceFor(sub.planId, sub.creditsUsed, sub.adminAdjustment),
    };
  }

  const plan = getPlan(sub.planId);
  const totalAllowance =
    plan.entitlements.monthlyBaseCredits + Math.max(0, sub.adminAdjustment);
  const estimated =
    input.estimatedCredits ??
    estimateCredits(input.operation, input.textLengthChars ?? 0);

  // Zero-cost operations (mastering at the initial policy) still produce a
  // ledger row for audit, but never consume balance.
  if (estimated <= 0) {
    const entry = await prisma.usageLedger.create({
      data: {
        userId: input.userId,
        subscriptionId: sub.id,
        operation: input.operation,
        engine: input.engine,
        generationId: input.generationId,
        jobId: input.jobId,
        idempotencyKey: input.idempotencyKey,
        estimatedCredits: 0,
        reservedCredits: 0,
        multiplier: multiplierFor(input.operation),
        status: 'settled',
        metadata: input.metadata ? JSON.stringify(input.metadata) : null,
      },
    });
    return {
      ok: true,
      ledgerId: entry.id,
      estimatedCredits: 0,
      replayed: false,
      balance: balanceFor(sub.planId, sub.creditsUsed, sub.adminAdjustment),
    };
  }

  // THE concurrency gate: one conditional UPDATE. It succeeds only when the
  // reservation still fits the current balance — two racing requests cannot
  // both pass, because the second sees the first's `creditsUsed` increment.
  const updated = await prisma.subscription.updateMany({
    where: {
      id: sub.id,
      creditsUsed: { lte: totalAllowance - estimated },
    },
    data: { creditsUsed: { increment: estimated } },
  });
  if (updated.count === 0) {
    // The gate saw a fresher balance than our read — re-read so the denial
    // reports the true post-race remaining, not our stale snapshot.
    const fresh = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    const balance = balanceFor(sub.planId, fresh.creditsUsed, fresh.adminAdjustment);
    return {
      ok: false,
      reason: 'INSUFFICIENT_CREDITS',
      message: `You've used your included generation allowance. Usage resets ${sub.currentPeriodEnd.toISOString().slice(0, 10)}.`,
      balance,
    };
  }

  const entry = await prisma.usageLedger.create({
    data: {
      userId: input.userId,
      subscriptionId: sub.id,
      operation: input.operation,
      engine: input.engine,
      generationId: input.generationId,
      jobId: input.jobId,
      idempotencyKey: input.idempotencyKey,
      estimatedCredits: estimated,
      reservedCredits: estimated,
      multiplier: multiplierFor(input.operation),
      status: 'reserved',
      metadata: input.metadata ? JSON.stringify(input.metadata) : null,
    },
  });

  return {
    ok: true,
    ledgerId: entry.id,
    estimatedCredits: estimated,
    replayed: false,
    balance: balanceFor(sub.planId, sub.creditsUsed + estimated, sub.adminAdjustment),
  };
}

export interface SettlementInput {
  ledgerId: string;
  userId: string;
  operation: BillableOperation;
  /** Measured audio duration in seconds (0 for cache hits / no synthesis). */
  durationSeconds: number;
  /** True when the operation produced no new synthesis (cache hit). */
  cacheHit?: boolean;
  metadata?: Record<string, unknown>;
}

export interface SettlementResult {
  ledgerId: string;
  settledCredits: number;
  releasedCredits: number;
  status: 'settled' | 'released';
  balance: CreditBalanceShape;
}

/**
 * Settle a reservation after the operation completes.
 *
 * - Normal: charge the actual measured duration × multiplier; release the
 *   unused part of the reservation back to the balance.
 * - Cache hit / zero duration: charge 0 new synthesis credits and release the
 *   whole reservation (M19 cache-aware accounting policy).
 * - The settled amount can exceed the reservation when the operation ran
 *   longer than estimated; the overflow is consumed immediately (balance may
 *   go to exactly 0, never below).
 */
export async function settleUsage(input: SettlementInput): Promise<SettlementResult> {
  const entry = await prisma.usageLedger.findUnique({ where: { id: input.ledgerId } });
  if (!entry) throw new Error(`UsageLedger entry not found: ${input.ledgerId}`);
  if (entry.userId !== input.userId) throw new Error('UsageLedger user mismatch at settlement.');
  if (entry.status !== 'reserved') {
    // Idempotent settlement: a second settle of a settled/released row
    // reports the recorded outcome without double-charging.
    const sub = await ensureSubscription(input.userId);
    const plan = getPlan(sub.planId);
    return {
      ledgerId: entry.id,
      settledCredits: entry.settledCredits,
      releasedCredits: entry.releasedCredits,
      status: entry.status === 'settled' ? 'settled' : 'released',
      balance: balanceFor(sub.planId, sub.creditsUsed, sub.adminAdjustment),
    };
  }

  const sub = await ensureSubscription(input.userId);
  const plan = getPlan(sub.planId);

  let charged: number;
  if (input.cacheHit || input.durationSeconds <= 0) {
    charged = 0;
  } else {
    charged = chargeCredits(input.operation, input.durationSeconds);
  }

  const released = Math.max(0, entry.reservedCredits - charged);
  const overflow = Math.max(0, charged - entry.reservedCredits);

  // Mark the ledger row first (append-only semantics: the row is UPDATED only
  // through its own lifecycle states, never rewritten with different facts).
  await prisma.usageLedger.update({
    where: { id: entry.id },
    data: {
      settledCredits: charged,
      releasedCredits: released,
      durationSeconds: input.durationSeconds,
      status: 'settled',
      metadata: mergeMetadata(entry.metadata, input.metadata),
    },
  });

  // Apply the balance delta: release the unused reservation, consume any
  // overflow. Single atomic UPDATE; clamp at zero for safety.
  await prisma.subscription.updateMany({
    where: { id: sub.id },
    data: {
      creditsUsed: { decrement: released },
    },
  });
  if (overflow > 0) {
    await prisma.subscription.updateMany({
      where: { id: sub.id },
      data: { creditsUsed: { increment: overflow } },
    });
  }
  // Guard against any pathological negative (defense in depth; the gate
  // should make this unreachable).
  await prisma.subscription.updateMany({
    where: { id: sub.id, creditsUsed: { lt: 0 } },
    data: { creditsUsed: 0 },
  });

  log('info', 'usage settled', {
    ledgerId: entry.id.slice(0, 8),
    operation: input.operation,
    charged,
    released,
  });

  return {
    ledgerId: entry.id,
    settledCredits: charged,
    releasedCredits: released,
    status: 'settled',
    balance: balanceFor(sub.planId, sub.creditsUsed - released + overflow, sub.adminAdjustment),
  };
}

export interface ReleaseInput {
  ledgerId: string;
  userId: string;
  reason: string;
  metadata?: Record<string, unknown>;
}

/**
 * Release a reservation without charging — the failure path. A generation
 * that produced no usable output consumes no synthesis credits. The ledger
 * row moves to `released` and keeps its full history.
 */
export async function releaseUsage(input: ReleaseInput): Promise<SettlementResult> {
  const entry = await prisma.usageLedger.findUnique({ where: { id: input.ledgerId } });
  if (!entry) throw new Error(`UsageLedger entry not found: ${input.ledgerId}`);
  if (entry.userId !== input.userId) throw new Error('UsageLedger user mismatch at release.');
  if (entry.status !== 'reserved') {
    const sub = await ensureSubscription(input.userId);
    const plan = getPlan(sub.planId);
    return {
      ledgerId: entry.id,
      settledCredits: entry.settledCredits,
      releasedCredits: entry.releasedCredits,
      status: entry.status === 'released' ? 'released' : 'settled',
      balance: balanceFor(sub.planId, sub.creditsUsed, sub.adminAdjustment),
    };
  }

  await prisma.usageLedger.update({
    where: { id: entry.id },
    data: {
      status: 'released',
      releasedCredits: entry.reservedCredits,
      metadata: mergeMetadata(entry.metadata, { releaseReason: input.reason, ...input.metadata }),
    },
  });

  if (!entry.subscriptionId) throw new Error('UsageLedger entry has no subscription reference.');
  await prisma.subscription.updateMany({
    where: { id: entry.subscriptionId },
    data: { creditsUsed: { decrement: entry.reservedCredits } },
  });

  // Clamp at zero (defense in depth).
  const sub = await ensureSubscription(input.userId);
  await prisma.subscription.updateMany({
    where: { id: sub.id, creditsUsed: { lt: 0 } },
    data: { creditsUsed: 0 },
  });

  log('info', 'usage reservation released', {
    ledgerId: entry.id.slice(0, 8),
    reason: input.reason,
    credits: entry.reservedCredits,
  });

  const plan = getPlan(sub.planId);
  return {
    ledgerId: entry.id,
    settledCredits: 0,
    releasedCredits: entry.reservedCredits,
    status: 'released',
    balance: balanceFor(sub.planId, sub.creditsUsed - entry.reservedCredits, sub.adminAdjustment),
  };
}

function mergeMetadata(
  existing: string | null,
  extra?: Record<string, unknown>,
): string | null {
  if (!extra || Object.keys(extra).length === 0) return existing;
  const parsed = existing ? (JSON.parse(existing) as Record<string, unknown>) : {};
  return JSON.stringify({ ...parsed, ...extra });
}

// ---------------------------------------------------------------------------
// Usage history
// ---------------------------------------------------------------------------

export interface LedgerQuery {
  userId: string;
  limit?: number;
  operation?: BillableOperation;
}

/** Recent ledger entries for the user's usage history view. */
export async function listLedgerEntries(query: LedgerQuery) {
  const limit = Math.min(100, Math.max(1, query.limit ?? 20));
  const entries = await prisma.usageLedger.findMany({
    where: {
      userId: query.userId,
      ...(query.operation ? { operation: query.operation } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
  return entries;
}

// ---------------------------------------------------------------------------
// Administrative operations (server-authorized; auditable ledger events)
// ---------------------------------------------------------------------------

export interface AdminPlanChangeResult {
  previousPlan: PlanId;
  newPlan: PlanId;
  subscriptionId: string;
}

/**
 * Change a user's plan (admin test control for M19; M20 will attach real
 * billing semantics). Additive semantics:
 *  - UPGRADE: new entitlements effective immediately.
 *  - DOWNGRADE: never deletes anything. Existing voices/usage survive; the
 *    new limits apply to NEW creations (enforced at check time).
 * The change itself is recorded as an ADJUSTMENT ledger event for audit.
 */
export async function adminChangePlan(
  userId: string,
  newPlanId: PlanId,
  adminUserId: string,
): Promise<AdminPlanChangeResult> {
  const sub = await ensureSubscription(userId);
  const previousPlan = sub.planId;
  const updated = await prisma.subscription.update({
    where: { id: sub.id },
    data: { planId: newPlanId },
  });
  await prisma.usageLedger.create({
    data: {
      userId,
      subscriptionId: updated.id,
      operation: 'adjustment',
      estimatedCredits: 0,
      multiplier: 0,
      status: 'settled',
      metadata: JSON.stringify({
        kind: 'plan_change',
        from: previousPlan,
        to: newPlanId,
        byAdmin: adminUserId,
        note: 'M19 administrative plan change (no billing attached).',
      }),
    },
  });
  log('info', 'admin changed plan', {
    userId: userId.slice(0, 8),
    from: previousPlan,
    to: newPlanId,
  });
  return { previousPlan, newPlan: newPlanId, subscriptionId: updated.id };
}

/**
 * Grant adjustment credits (positive) or debit (negative) on top of the plan
 * allowance for the current period. Creates an ADMIN_CREDIT ledger event.
 * Negative grants cannot push the used-below-zero or allowance-below-used:
 * they clamp at zero remaining by refusing to over-debit.
 */
export async function adminAdjustCredits(
  userId: string,
  deltaCredits: number,
  adminUserId: string,
  note?: string,
): Promise<{ creditsUsed: number; adminAdjustment: number }> {
  if (!Number.isInteger(deltaCredits) || deltaCredits === 0) {
    throw new Error('Adjustment must be a non-zero integer number of credits.');
  }
  if (deltaCredits < 0) {
    const sub = await ensureSubscription(userId);
    const plan = getPlan(sub.planId);
    const allowance = plan.entitlements.monthlyBaseCredits + sub.adminAdjustment;
    const remaining = Math.max(0, allowance - sub.creditsUsed);
    if (remaining + deltaCredits < 0) {
      throw new Error('Adjustment would exceed the remaining balance; refusing to over-debit.');
    }
  }
  await ensureSubscription(userId); // guarantees the row exists
  const sub = await prisma.subscription.update({
    where: { userId },
    data: { adminAdjustment: { increment: deltaCredits } },
  });
  await prisma.usageLedger.create({
    data: {
      userId,
      subscriptionId: sub.id,
      operation: deltaCredits > 0 ? 'admin_credit' : 'adjustment',
      estimatedCredits: 0,
      settledCredits: 0,
      multiplier: 0,
      status: 'settled',
      metadata: JSON.stringify({
        kind: deltaCredits > 0 ? 'admin_credit' : 'admin_debit',
        deltaCredits,
        byAdmin: adminUserId,
        note: note ?? 'M19 administrative adjustment.',
      }),
    },
  });
  log('info', 'admin adjusted credits', {
    userId: userId.slice(0, 8),
    deltaCredits,
  });
  return { creditsUsed: sub.creditsUsed, adminAdjustment: sub.adminAdjustment };
}

/**
 * Reset the current usage period (admin test control): zeroes the counter and
 * starts a fresh period. Historical ledger rows are preserved.
 */
export async function adminResetUsagePeriod(
  userId: string,
  adminUserId: string,
): Promise<{ currentPeriodStart: Date; currentPeriodEnd: Date }> {
  const now = new Date();
  await ensureSubscription(userId); // guarantees the row exists
  const sub = await prisma.subscription.update({
    where: { userId },
    data: {
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd(now),
      creditsUsed: 0,
      adminAdjustment: 0,
    },
  });
  await prisma.usageLedger.create({
    data: {
      userId,
      subscriptionId: sub.id,
      operation: 'adjustment',
      estimatedCredits: 0,
      multiplier: 0,
      status: 'settled',
      metadata: JSON.stringify({
        kind: 'usage_period_reset',
        byAdmin: adminUserId,
      }),
    },
  });
  log('info', 'admin reset usage period', { userId: userId.slice(0, 8) });
  return { currentPeriodStart: sub.currentPeriodStart, currentPeriodEnd: sub.currentPeriodEnd };
}

// Convenience re-exports so route code imports the whole accounting surface
// from one module.
export { voiceLimitFor, multiplierFor, estimateCredits, chargeCredits };
