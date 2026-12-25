import 'server-only';
import { ApiError } from './errors';
import type { EntitlementDecision } from './entitlements';
import type { PlanId } from './plans';
import {
  reserveCredits,
  releaseUsage,
  settleUsage,
  type ReservationInput,
  type ReservationResult,
} from './subscription';

// ===========================================================================
// M19 â ENFORCEMENT BRIDGE
//
// The seam between the centralized entitlement/accounting services and
// route/service code. Everything product-facing calls THESE helpers; no
// route ever inspects a plan id. A denial anywhere in this file is a
// structured ApiError whose `code` is the machine-readable entitlement
// reason â the API error channel the whole repository already uses.
// ===========================================================================

/** HTTP status per structured denial reason (correct REST semantics). */
const DENIAL_STATUS: Record<string, number> = {
  PLAN_REQUIRED: 403,
  FEATURE_NOT_INCLUDED: 403,
  VOICE_LIMIT_REACHED: 403,
  STORAGE_LIMIT_REACHED: 403,
  INSUFFICIENT_CREDITS: 402,
  SUBSCRIPTION_INACTIVE: 403,
  SUBSCRIPTION_EXPIRED: 403,
  USAGE_PERIOD_EXPIRED: 403,
  ENGINE_NOT_INCLUDED: 403,
};

/** Turn a structured entitlement decision into the repo's standard error. */
export function denialError(decision: EntitlementDecision): ApiError {
  const reason = decision.reason ?? 'FEATURE_NOT_INCLUDED';
  return new ApiError(DENIAL_STATUS[reason] ?? 403, reason, decision.message ?? 'Not allowed.', {
    ...(decision.requiredPlan ? { requiredPlan: decision.requiredPlan } : {}),
    ...decision.details,
  });
}

/** Assert the user may use a feature; throws a structured denial otherwise. */
export async function assertFeature(
  userId: string,
  feature: Parameters<typeof import('./subscription').userFeatureDecision>[1],
): Promise<void> {
  const { userFeatureDecision } = await import('./subscription');
  const decision = await userFeatureDecision(userId, feature);
  if (!decision.allowed) throw denialError(decision);
}

/**
 * Assert the user may use a TTS engine. Pocket TTS is included on every
 * plan; unregistered legacy engine ids deny with ENGINE_NOT_INCLUDED.
 */
export async function assertEngine(userId: string, engine: string): Promise<void> {
  const { userEngineDecision } = await import('./subscription');
  const decision = await userEngineDecision(userId, engine);
  if (!decision.allowed) throw denialError(decision);
}

/** Assert the user may create another voice (plan voice limit). */
export async function assertVoiceCapacity(userId: string): Promise<void> {
  const { canCreateVoice } = await import('./subscription');
  const decision = await canCreateVoice(userId);
  if (!decision.allowed) throw denialError(decision);
}

/**
 * Reserve credits for an operation or throw a structured denial. The
 * concurrency gate (single conditional UPDATE) and idempotency replay live
 * inside reserveCredits â this wrapper only maps denials to ApiError.
 */
export async function reserveOrThrow(input: ReservationInput): Promise<ReservationResult & { ok: true }> {
  const reservation = await reserveCredits(input);
  if (!reservation.ok) {
    throw new ApiError(
      DENIAL_STATUS[reservation.reason] ?? 402,
      reservation.reason,
      reservation.message,
      { balance: reservation.balance },
    );
  }
  return reservation;
}

export { releaseUsage, settleUsage };
export type { ReservationResult, PlanId };
