import 'server-only';
import { PLANS, type PlanId } from './plans';

// ===========================================================================
// M19 — CREDIT ACCOUNTING POLICY
//
// Users see MINUTES in the UI; the server accounts in CREDITS.
//
//   1 base credit = 1 second of standard synthesis.
//
// Included allowances (displayed minutes × 60):
//   FREE 600 · CREATOR 3,600 · PRO 10,800 · STUDIO 30,000 · BUSINESS 72,000
//
// Every billable operation applies an OPERATION MULTIPLIER. The multipliers
// below are INITIAL DEVELOPMENT VALUES chosen for deterministic testing and
// honest accounting — they are explicitly NOT commercial pricing and MUST be
// re-benchmarked before M20 attaches real money. The multiplier applied to
// each operation is always recorded on its usage-ledger row.
// ===========================================================================

/** The operations the accounting system can price. */
export const BILLABLE_OPERATIONS = [
  'generation',
  'preview',
  'director_generation',
  'mastering',
  'adjustment',
  'refund',
  'admin_credit',
] as const;
export type BillableOperation = (typeof BILLABLE_OPERATIONS)[number];

/**
 * Initial development multipliers (credits charged per second of audio
 * produced). Pocket TTS is the sole voice engine; previews run on Pocket too. Mastering costs zero for now — no
 * benchmark exists, and the mission forbids faking a cost.
 *
 * CHANGE-CONTROL: to adjust, edit this table and its unit test
 * (tests/unit-plans.test.ts) together. Never price at call sites.
 */
export const OPERATION_MULTIPLIERS: Record<BillableOperation, number> = {
  generation: 1,
  preview: 0.2,
  director_generation: 1,
  mastering: 0, // zero until real benchmarking establishes a cost
  adjustment: 0, // adjustments are valued explicitly per event
  refund: 0, // refunds reverse a recorded charge
  admin_credit: 0, // admin grants are valued explicitly per event
};

/** Multiplier lookup for an operation (unknown operations are not billable). */
export function multiplierFor(operation: BillableOperation): number {
  return OPERATION_MULTIPLIERS[operation] ?? 0;
}

/**
 * Estimate the credits an operation will consume.
 *
 * For synthesis operations the honest predictor available before synthesis is
 * the character count of the text: measured VoxClone throughput is roughly
 * 14 characters of narration per second of audio (the historical calibration
 * model in src/lib/synthesis-calibration.ts). The estimate is deliberately
 * rounded UP and floored at one credit-second so a reservation always covers
 * at least one second of audio.
 */
export const CHARS_PER_ESTIMATED_SECOND = 14;
export const MIN_ESTIMATED_CREDITS = 1;

export function estimateCredits(
  operation: BillableOperation,
  textLengthChars: number,
): number {
  const rawSeconds = Math.ceil(textLengthChars / CHARS_PER_ESTIMATED_SECOND);
  const seconds = Math.max(MIN_ESTIMATED_CREDITS, rawSeconds);
  // A multiplier can only ever scale the estimate; never return 0 for a
  // billable synthesis operation or a reservation would be free.
  const scaled = seconds * multiplierFor(operation);
  if (scaled <= 0) return 0;
  return Math.ceil(scaled);
}

/** Compute the actual charge in credits from measured audio duration. */
export function chargeCredits(
  operation: BillableOperation,
  durationSeconds: number,
): number {
  const scaled = durationSeconds * multiplierFor(operation);
  // Charge in whole credits, rounding half up; a real charge below one
  // credit-second rounds to one (a cache/zero-duration path settles 0
  // explicitly instead of calling this).
  return Math.max(1, Math.round(scaled));
}

// ---------------------------------------------------------------------------
// Balance helpers
// ---------------------------------------------------------------------------

export interface CreditBalance {
  /** Total allowance for the current period (allowance + admin adjustments). */
  allowance: number;
  /** Credits consumed/reserved so far in the current period. */
  used: number;
  /** allowance − used (never negative). */
  remaining: number;
}

export function balanceFor(planId: PlanId, used: number, adminAdjustment = 0): CreditBalance {
  const allowance = PLANS[planId].entitlements.monthlyBaseCredits + Math.max(0, adminAdjustment);
  const remaining = Math.max(0, allowance - used);
  return { allowance, used, remaining };
}

/**
 * Low-balance thresholds for UI warnings (Section AA): a warning fires when
 * remaining/allowance drops to or below a threshold. Server behavior never
 * depends on these — at zero the reservation gate blocks billable operations.
 */
export const LOW_BALANCE_THRESHOLDS = [0.5, 0.2, 0.1, 0] as const;
