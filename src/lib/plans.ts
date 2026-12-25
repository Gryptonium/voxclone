import 'server-only';

// ===========================================================================
// M19 — CANONICAL PLAN CATALOGUE
//
// The single server-side source of truth for VoxClone's five commercial plans.
// Nothing anywhere else in the codebase may branch on a plan id (no
// `if (plan === "PRO")` scattered through routes/components): all product
// decisions resolve through this catalogue and the entitlement matrix below.
//
// These are M19 catalogue/display values. There is NO real payment processing
// in M19 (M20 will attach a card-only billing provider); provider price IDs
// are reserved as nullable fields so M20 can attach them without a schema or
// catalogue-structure change.
//
// Display minutes and internal credits: 1 base credit = 1 second of standard
// synthesis (see BASE_CREDIT_SECONDS). The displayed "generation minutes" are
// the allowance expressed in minutes: 600 credits → 10 minutes.
// ===========================================================================

/** Base credit conversion: 1 base credit = 1 second of standard synthesis. */
export const BASE_CREDIT_SECONDS = 1;

/** Seconds per displayed minute (60 base credits). */
export const SECONDS_PER_MINUTE = 60;

/**
 * Plan identifiers. The canonical set — exactly five, in upgrade order
 * (cheapest → most capable). The Prisma Subscription.planId column stores
 * these as plain strings; validity is enforced via this catalogue, never by
 * trusting client input.
 */
export const PLAN_IDS = ['FREE', 'CREATOR', 'PRO', 'STUDIO', 'BUSINESS'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

/**
 * Subscription statuses (mirrors the Subscription.status column values).
 * M19 local subscriptions are normally `active`; the remaining states exist
 * so M20 billing states map onto real handling instead of ad-hoc strings.
 */
export const SUBSCRIPTION_STATUSES = [
  'active',
  'trialing',
  'past_due',
  'cancelled',
  'expired',
  'paused',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** A subscription is only entitled while it holds one of these statuses. */
export const ENTITLED_STATUSES: readonly SubscriptionStatus[] = ['active', 'trialing'];

/**
 * Engine entitlement values:
 *  - true  → the engine is included (subject to credit allowance).
 *  - false → not included.
 *
 * Pocket TTS is the sole voice engine and is included on every plan. Legacy
 * engines ('chatterbox', 'obi') were removed from the runtime in v1.2.0 and
 * no longer appear in the catalogue at all — they can be neither granted nor
 * denied because no code path can select them.
 */
export type EngineEntitlement = boolean;
export type EngineId = 'pocket';

/**
 * Which product features a plan includes. Every key maps to a feature that
 * actually exists in this repository (verified against the M0–M18 codebase):
 *  - pocket engine: real provider (M3)
 *  - preview: Studio "Generate Preview" workflow (M4/M18)
 *  - studio: Studio generation UI (M4)
 *  - director: Director multi-segment narration (M2/M6)
 *  - editor: waveform audio editor (M9)
 *  - masteringStandard / masteringAdvanced: narration mastering presets
 *    (M10) — advanced maps to higher-tier preset ceilings, not a new feature
 *  - mp3Export: MP3 output/export path (M2/M9 — verified supported)
 *  - courseWorkflow: course project management (M6)
 *  - batchGeneration: Studio/Director multi-segment runs (Director segment
 *    jobs exist; standalone Studio batch upload does NOT — therefore the
 *    entitlement is marked FUTURE below and not enforced as a gate yet)
 *  - apiAccess / teamSeats: NO product surface exists → FUTURE metadata only
 */
export interface PlanFeatures {
  pocket: boolean;
  preview: boolean;
  studio: boolean;
  director: boolean;
  editor: boolean;
  masteringStandard: boolean;
  masteringAdvanced: boolean;
  mp3Export: boolean;
  courseWorkflow: boolean;
  batchGeneration: boolean;
  /** FUTURE — metadata only; no API surface exists in M19. Never advertised as available. */
  apiAccess: 'future';
  /** FUTURE — metadata only; no team functionality exists in M19. */
  teamSeats: 'future';
}

export interface PlanEntitlements {
  /** Monthly included allowance in BASE CREDITS (1 credit = 1 second). */
  monthlyBaseCredits: number;
  /** Maximum concurrently active (non-deleted) voice profiles. */
  voiceLimit: number;
  /** Per-user storage quota in bytes (integrates with the M8 storage stack). */
  storageQuotaBytes: number;
  /** Per-plan monthly generation count cap (existing M1-style guard, per plan). */
  monthlyGenerationCountLimit: number;
  engines: Record<EngineId, EngineEntitlement>;
  features: PlanFeatures;
  /**
   * Dashboard/pricing prominence: -1 = none, 0 = not highlighted,
   * 1 = highlighted (Pro is the recommended tier).
   */
  priority: number;
}

export interface PlanDefinition {
  id: PlanId;
  displayName: string;
  description: string;
  /** Monthly display price in USD (catalogue value — no billing in M19). */
  monthlyPriceUsd: number;
  /**
   * Annual display price placeholder for M20. Null = not offered yet; the UI
   * must never present annual checkout as functional.
   */
  annualPriceUsd: number | null;
  entitlements: PlanEntitlements;
  /**
   * M20 hook: billing-provider price IDs. Null until a provider is attached
   * (M19 has no payment processing — these must never be fabricated).
   */
  providerPriceIds: {
    monthly: string | null;
    annual: string | null;
  };
}

// ---------------------------------------------------------------------------
// Storage quotas: plan tiers over the deployment default (1 GiB). Business
// doubles Pro; Studio sits between. Values are policy, changeable here.
// ---------------------------------------------------------------------------
const GIB = 1024 * 1024 * 1024;

// ---------------------------------------------------------------------------
// THE catalogue — one definition per plan, ordered FREE → BUSINESS.
// ---------------------------------------------------------------------------

export const PLANS: Record<PlanId, PlanDefinition> = {
  FREE: {
    id: 'FREE',
    displayName: 'Free',
    description: 'Consented voice cloning with the essentials. Try the studio with your own voice.',
    monthlyPriceUsd: 0,
    annualPriceUsd: null,
    entitlements: {
      // 10 displayed minutes = 600 seconds of standard synthesis.
      monthlyBaseCredits: 600,
      voiceLimit: 1,
      storageQuotaBytes: 1 * GIB,
      monthlyGenerationCountLimit: 20,
      engines: { pocket: true },
      features: {
        pocket: true,
        preview: true,
        studio: true,
        director: true,
        editor: true,
        masteringStandard: false,
        masteringAdvanced: false,
        mp3Export: false,
        courseWorkflow: false,
        batchGeneration: false,
        apiAccess: 'future',
        teamSeats: 'future',
      },
      priority: -1,
    },
    providerPriceIds: { monthly: null, annual: null },
  },

  CREATOR: {
    id: 'CREATOR',
    displayName: 'Creator',
    description: 'For solo creators publishing regularly. Full studio, MP3 export, mastering.',
    monthlyPriceUsd: 9.99,
    annualPriceUsd: null,
    entitlements: {
      // 60 displayed minutes.
      monthlyBaseCredits: 3600,
      voiceLimit: 5,
      storageQuotaBytes: 2 * GIB,
      monthlyGenerationCountLimit: 100,
      engines: { pocket: true },
      features: {
        pocket: true,
        preview: true,
        studio: true,
        director: true,
        editor: true,
        masteringStandard: true,
        masteringAdvanced: false,
        mp3Export: true,
        courseWorkflow: false,
        batchGeneration: false,
        apiAccess: 'future',
        teamSeats: 'future',
      },
      priority: 0,
    },
    providerPriceIds: { monthly: null, annual: null },
  },

  PRO: {
    id: 'PRO',
    displayName: 'Pro',
    description: 'Everything in Creator with advanced mastering, course workflows, and more headroom.',
    monthlyPriceUsd: 19.99,
    annualPriceUsd: null,
    entitlements: {
      // 180 displayed minutes.
      monthlyBaseCredits: 10800,
      voiceLimit: 15,
      storageQuotaBytes: 5 * GIB,
      monthlyGenerationCountLimit: 300,
      engines: { pocket: true },
      features: {
        pocket: true,
        preview: true,
        studio: true,
        director: true,
        editor: true,
        masteringStandard: true,
        masteringAdvanced: true,
        mp3Export: true,
        courseWorkflow: true,
        batchGeneration: false,
        apiAccess: 'future',
        teamSeats: 'future',
      },
      priority: 1,
    },
    providerPriceIds: { monthly: null, annual: null },
  },

  STUDIO: {
    id: 'STUDIO',
    displayName: 'Studio',
    description: 'For production teams. Batch narration runs and the largest included allowances.',
    monthlyPriceUsd: 39.99,
    annualPriceUsd: null,
    entitlements: {
      // 500 displayed minutes.
      monthlyBaseCredits: 30000,
      voiceLimit: 50,
      storageQuotaBytes: 10 * GIB,
      monthlyGenerationCountLimit: 1000,
      engines: { pocket: true },
      features: {
        pocket: true,
        preview: true,
        studio: true,
        director: true,
        editor: true,
        masteringStandard: true,
        masteringAdvanced: true,
        mp3Export: true,
        courseWorkflow: true,
        // Director segment jobs support batched narration; the entitlement is
        // real where that flow exists. A standalone Studio batch uploader is
        // NOT implemented — the UI must not claim one.
        batchGeneration: true,
        apiAccess: 'future',
        teamSeats: 'future',
      },
      priority: 0,
    },
    providerPriceIds: { monthly: null, annual: null },
  },

  BUSINESS: {
    id: 'BUSINESS',
    displayName: 'Business',
    description: 'The full platform: maximum voices, allowances, and priority support metadata. API and team features arrive with later milestones.',
    monthlyPriceUsd: 79.99,
    annualPriceUsd: null,
    entitlements: {
      // 1,200 displayed minutes.
      monthlyBaseCredits: 72000,
      voiceLimit: 100,
      storageQuotaBytes: 20 * GIB,
      monthlyGenerationCountLimit: 3000,
      engines: { pocket: true },
      features: {
        pocket: true,
        preview: true,
        studio: true,
        director: true,
        editor: true,
        masteringStandard: true,
        masteringAdvanced: true,
        mp3Export: true,
        courseWorkflow: true,
        batchGeneration: true,
        // Metadata only — no API surface exists in M19. Never presented as
        // available anywhere in the UI.
        apiAccess: 'future',
        teamSeats: 'future',
      },
      priority: 0,
    },
    providerPriceIds: { monthly: null, annual: null },
  },
};

// ---------------------------------------------------------------------------
// Access helpers — the ONLY sanctioned ways to read plan data.
// ---------------------------------------------------------------------------

/** Ordered list for pricing pages (FREE → BUSINESS). */
export function listPlans(): PlanDefinition[] {
  return PLAN_IDS.map((id) => PLANS[id]);
}

/** Resolve a plan definition; throws on an unknown id (never silently defaults). */
export function getPlan(planId: string): PlanDefinition {
  const plan = PLANS[planId as PlanId];
  if (!plan) throw new Error(`Unknown plan id: ${planId}`);
  return plan;
}

/** True when the string is a canonical plan id. */
export function isPlanId(value: string): value is PlanId {
  return (PLAN_IDS as readonly string[]).includes(value);
}

/** Convert a base-credit allowance into displayed standard minutes. */
export function creditsToMinutes(credits: number): number {
  return Math.round(credits / (BASE_CREDIT_SECONDS * SECONDS_PER_MINUTE));
}

/** Convert displayed minutes into base credits (catalogue authoring helper). */
export function minutesToCredits(minutes: number): number {
  return minutes * SECONDS_PER_MINUTE / BASE_CREDIT_SECONDS;
}

/** The default plan for new and backfilled users. */
export const DEFAULT_PLAN_ID: PlanId = 'FREE';
