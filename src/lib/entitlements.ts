import 'server-only';
import {
  PLANS,
  getPlan,
  type PlanDefinition,
  type PlanId,
  type EngineId,
} from './plans';

// ===========================================================================
// M19 — ENTITLEMENT MATRIX
//
// Centralized feature resolution over the canonical plan catalogue. Every
// "can this user do X?" decision goes through here; routes and components
// never branch on plan ids.
//
// Denials are structured, machine-readable reasons so the frontend renders
// accurate messages ("Advanced Mastering requires Pro") from backend truth.
// ===========================================================================

/**
 * Structured denial reasons. Machine-readable — API responses carry the code,
 * the UI derives human copy from it (never the reverse).
 */
export const DENIAL_REASONS = [
  'PLAN_REQUIRED',
  'FEATURE_NOT_INCLUDED',
  'VOICE_LIMIT_REACHED',
  'STORAGE_LIMIT_REACHED',
  'INSUFFICIENT_CREDITS',
  'SUBSCRIPTION_INACTIVE',
  'SUBSCRIPTION_EXPIRED',
  'USAGE_PERIOD_EXPIRED',
  'ENGINE_NOT_INCLUDED',
] as const;
export type DenialReason = (typeof DENIAL_REASONS)[number];

/** A machine-readable entitlement decision. */
export interface EntitlementDecision {
  allowed: boolean;
  reason?: DenialReason;
  /** Present for PLAN_REQUIRED: the minimum plan that includes the feature. */
  requiredPlan?: PlanId;
  /** Human-readable explanation derived server-side (UI may re-render it). */
  message?: string;
  /** Machine context (e.g. current/required plan, limits). */
  details?: Record<string, unknown>;
}

function allow(): EntitlementDecision {
  return { allowed: true };
}

function deny(
  reason: DenialReason,
  message: string,
  extra?: { requiredPlan?: PlanId; details?: Record<string, unknown> },
): EntitlementDecision {
  return { allowed: false, reason, message, ...extra };
}

// ---------------------------------------------------------------------------
// Plan order helpers
// ---------------------------------------------------------------------------

const PLAN_ORDER: PlanId[] = ['FREE', 'CREATOR', 'PRO', 'STUDIO', 'BUSINESS'];

/**
 * The cheapest plan that grants `feature` with value `true` — used to build
 * "requires Pro"-style messages from catalogue truth instead of hardcoding.
 */
export function minimumPlanFor(
  feature: keyof PlanDefinition['entitlements']['features'],
): PlanId | null {
  for (const id of PLAN_ORDER) {
    if (PLANS[id].entitlements.features[feature] === true) return id;
  }
  return null;
}

/**
 * The cheapest plan whose engine entitlement is fully `true` — used for
 * engine denial copy. With Pocket on every plan, this returns a plan for any
 * registered engine.
 */
export function minimumPlanForEngine(engine: EngineId): PlanId | null {
  for (const id of PLAN_ORDER) {
    const e = PLANS[id].entitlements.engines[engine];
    if (e === true) return id;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Subscription-status gate
// ---------------------------------------------------------------------------

/** Statuses under which a subscription grants entitlements. */
export function statusEntitled(status: string): boolean {
  return status === 'active' || status === 'trialing';
}

// ---------------------------------------------------------------------------
// Feature / engine checks (pure — callers resolve the subscription first)
// ---------------------------------------------------------------------------

export interface FeatureCheckContext {
  planId: PlanId;
  status: string;
}

export function checkFeature(
  ctx: FeatureCheckContext,
  feature: keyof PlanDefinition['entitlements']['features'],
): EntitlementDecision {
  if (!statusEntitled(ctx.status)) {
    return deny('SUBSCRIPTION_INACTIVE', 'Your subscription is not active.');
  }
  const value = PLANS[ctx.planId].entitlements.features[feature];
  if (value === true) return allow();
  if (value === 'future') {
    // Future features are never granted and never denied as a plan issue —
    // they do not exist in the product yet.
    return deny('FEATURE_NOT_INCLUDED', 'This feature is not available yet.');
  }
  const required = minimumPlanFor(feature);
  return deny(
    'PLAN_REQUIRED',
    required
      ? `This feature requires the ${PLANS[required].displayName} plan. Your current plan is ${PLANS[ctx.planId].displayName}.`
      : 'This feature is not included in your plan.',
    { requiredPlan: required ?? undefined, details: { currentPlan: ctx.planId } },
  );
}

export function checkEngine(
  ctx: FeatureCheckContext,
  engine: string,
): EntitlementDecision {
  if (!statusEntitled(ctx.status)) {
    return deny('SUBSCRIPTION_INACTIVE', 'Your subscription is not active.');
  }
  // The built-in `mock` provider is development infrastructure, not a
  // commercial engine: it renders synthetic placeholder speech with no
  // commercial value, so it is never plan-gated (seeded dev profiles and the
  // test suite generate through it regardless of plan).
  if (engine === 'mock') return allow();
  // Pocket TTS is the sole registered engine. Legacy ids ('chatterbox',
  // 'obi') are unregistered: they resolve to `false` and deny with
  // ENGINE_NOT_INCLUDED — fail-closed for any caller that bypasses schema
  // validation. Generation routes reject them earlier with a 400.
  const known = engine === 'pocket';
  const value = known ? PLANS[ctx.planId].entitlements.engines[engine as EngineId] : false;
  if (value === true) return allow();
  const required = minimumPlanForEngine(engine as EngineId);
  return deny(
    'ENGINE_NOT_INCLUDED',
    required
      ? `The ${engine} engine requires the ${PLANS[required].displayName} plan. Your current plan is ${PLANS[ctx.planId].displayName}.`
      : 'This engine is not included in your plan.',
    { requiredPlan: required ?? undefined, details: { currentPlan: ctx.planId, engine } },
  );
}

// ---------------------------------------------------------------------------
// Voice-limit check (pure)
// ---------------------------------------------------------------------------

export function voiceLimitFor(planId: PlanId): number {
  return PLANS[planId].entitlements.voiceLimit;
}

export function checkVoiceLimit(
  ctx: FeatureCheckContext,
  currentVoiceCount: number,
): EntitlementDecision {
  if (!statusEntitled(ctx.status)) {
    return deny('SUBSCRIPTION_INACTIVE', 'Your subscription is not active.');
  }
  const limit = voiceLimitFor(ctx.planId);
  if (currentVoiceCount < limit) return allow();
  return deny(
    'VOICE_LIMIT_REACHED',
    `You've reached the ${limit}-voice limit of the ${PLANS[ctx.planId].displayName} plan. Delete a voice or upgrade to add more.`,
    { details: { currentPlan: ctx.planId, used: currentVoiceCount, limit } },
  );
}

// ---------------------------------------------------------------------------
// Public/sanitized catalogue projection
// ---------------------------------------------------------------------------

export interface PublicPlan {
  id: PlanId;
  displayName: string;
  description: string;
  monthlyPriceUsd: number;
  annualPriceUsd: number | null;
  includedMinutes: number;
  voiceLimit: number;
  storageQuotaBytes: number;
  features: string[];
  /** Features that exist only as future metadata — never advertised as live. */
  futureFeatures: string[];
  recommended: boolean;
}

const FEATURE_LABELS: Record<string, string> = {
  pocket: 'Pocket engine',
  preview: 'Generation previews',
  studio: 'Studio',
  director: 'Director narration',
  editor: 'Audio editor',
  masteringStandard: 'Mastering',
  masteringAdvanced: 'Advanced mastering',
  mp3Export: 'MP3 export',
  courseWorkflow: 'Course workflow',
  batchGeneration: 'Batch narration',
  apiAccess: 'API access',
  teamSeats: 'Team workspaces',
};

/**
 * Sanitized plan projection for public APIs: display values and truthful
 * feature lists only. Provider price IDs and internal metadata never leave
 * the server.
 */
export function publicPlan(plan: PlanDefinition): PublicPlan {
  const f = plan.entitlements.features;
  const features: string[] = [];
  const futureFeatures: string[] = [];
  const push = (key: string, present: boolean) => {
    if (!present) return;
    if (key === 'apiAccess' || key === 'teamSeats') {
      futureFeatures.push(FEATURE_LABELS[key]);
    } else {
      features.push(FEATURE_LABELS[key] ?? key);
    }
  };
  push('pocket', f.pocket);
  push('preview', f.preview);
  push('studio', f.studio);
  push('director', f.director);
  push('editor', f.editor);
  push('masteringStandard', f.masteringStandard);
  push('masteringAdvanced', f.masteringAdvanced);
  push('mp3Export', f.mp3Export);
  push('courseWorkflow', f.courseWorkflow);
  push('batchGeneration', f.batchGeneration);
  push('apiAccess', f.apiAccess === 'future');
  push('teamSeats', f.teamSeats === 'future');

  return {
    id: plan.id,
    displayName: plan.displayName,
    description: plan.description,
    monthlyPriceUsd: plan.monthlyPriceUsd,
    annualPriceUsd: plan.annualPriceUsd,
    includedMinutes: Math.round(plan.entitlements.monthlyBaseCredits / 60),
    voiceLimit: plan.entitlements.voiceLimit,
    storageQuotaBytes: plan.entitlements.storageQuotaBytes,
    features,
    futureFeatures,
    recommended: plan.entitlements.priority === 1,
  };
}

export function publicPlans(): PublicPlan[] {
  return (Object.keys(PLANS) as PlanId[]).map((id) => publicPlan(PLANS[id]));
}
