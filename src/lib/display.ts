// ===========================================================================
// M19 — DISPLAY LAYER (client-safe)
//
// The ONE owner of the credit→minute display conversion and the mapping from
// structured server denials to human copy. The server accounts in credits
// (1 base credit = 1 second of standard synthesis) and renders decisions as
// machine-readable codes; this module is where they become minutes and
// sentences. No component may do credit math or re-derive denial text itself.
//
// This file must stay importable from client components: no 'server-only',
// no Prisma, no API imports.
// ===========================================================================

/** Credits → displayed minutes. Inverse of the catalogue's includedMinutes. */
export function creditsToMinutes(credits: number): number {
  return Math.floor(credits / 60);
}

/** Minutes → credits (display inputs only — the server always owns the math). */
export function minutesToCredits(minutes: number): number {
  return Math.round(minutes * 60);
}

/**
 * True when remaining allowance is at or below a low-balance threshold
 * (Section AA). `thresholds` are fractions of the allowance, smallest last;
 * only genuine-enough levels warn — high remaining balances never do.
 */
export function isLowBalance(remainingCredits: number, allowanceCredits: number): boolean {
  if (allowanceCredits <= 0) return remainingCredits <= 0;
  const LOW_BALANCE_THRESHOLDS = [0.5, 0.2, 0.1, 0] as const;
  const ratio = remainingCredits / allowanceCredits;
  return LOW_BALANCE_THRESHOLDS.some((t) => ratio <= t);
}

// ---------------------------------------------------------------------------
// Structured denial rendering
// ---------------------------------------------------------------------------

/**
 * The subset of the repo's structured API error the UI renders. Every
 * enforcement denial arrives through ApiClientError with:
 *   code    — the machine-readable entitlement reason (DENIAL_REASONS)
 *   message — the server-derived human explanation
 *   details — machine context (balance, requiredPlan, used/limit, …)
 */
export interface DenialInfo {
  code: string;
  message?: string;
  details?: Record<string, unknown>;
}

export interface QuotaAction {
  label: string;
  href: string;
}

/** The plan-comparison entry point for quota denials. */
export const VIEW_PLANS_ACTION: QuotaAction = { label: 'View plans', href: '/pricing' };

/**
 * Render a structured enforcement denial truthfully (Section Z). The server's
 * own message is always the primary copy — the UI adds structured context the
 * message may not carry (balance figures, plan comparisons) and, for quota
 * denials, a View Plans action. Falls back to the code for unknown reasons so
 * nothing is silently lost.
 */
export function denialView(info: DenialInfo): {
  headline: string;
  lines: string[];
  action: QuotaAction | null;
} {
  const message = info.message?.trim() || 'This operation was not allowed.';
  const lines: string[] = [];
  let action: QuotaAction | null = null;

  const requiredPlan = typeof info.details?.requiredPlan === 'string' ? info.details.requiredPlan : null;
  const currentPlan = typeof info.details?.currentPlan === 'string' ? info.details.currentPlan : null;
  const balance = readBalance(info.details?.balance);

  switch (info.code) {
    case 'INSUFFICIENT_CREDITS': {
      if (balance && balance.remainingMinutes !== null && balance.allowanceMinutes !== null) {
        lines.push(
          `You've used your included generation allowance (${creditsToMinutes(balance.used ?? 0)} of ${balance.allowanceMinutes} min). ${balance.remainingMinutes} min remaining.`,
        );
      } else if (balance && balance.remainingCredits !== null) {
        lines.push(`Remaining balance: ${balance.remainingCredits} credits.`);
      }
      lines.push('Usage resets at the start of your next billing period.');
      action = VIEW_PLANS_ACTION;
      break;
    }
    case 'VOICE_LIMIT_REACHED': {
      const used = numberOr(info.details?.used, null);
      const limit = numberOr(info.details?.limit, null);
      if (used !== null && limit !== null) lines.push(`Voice usage: ${used} of ${limit} on your current plan.`);
      action = VIEW_PLANS_ACTION;
      break;
    }
    case 'PLAN_REQUIRED': {
      if (requiredPlan && currentPlan) {
        lines.push(`Current plan: ${planLabel(currentPlan)} · Required: ${planLabel(requiredPlan)}.`);
      }
      action = VIEW_PLANS_ACTION;
      break;
    }
    case 'ENGINE_NOT_INCLUDED': {
      if (requiredPlan && currentPlan) {
        lines.push(`Current plan: ${planLabel(currentPlan)} · Required: ${planLabel(requiredPlan)}.`);
      } else if (currentPlan) {
        lines.push(`Current plan: ${planLabel(currentPlan)}.`);
      }
      action = VIEW_PLANS_ACTION;
      break;
    }
    case 'FEATURE_NOT_INCLUDED':
    case 'STORAGE_LIMIT_REACHED':
    case 'SUBSCRIPTION_INACTIVE':
    case 'SUBSCRIPTION_EXPIRED':
    case 'USAGE_PERIOD_EXPIRED':
      break;
    default:
      // Unknown code: keep the server message and the raw code visible so
      // nothing is silently swallowed.
      lines.push(`Reason: ${info.code}`);
      break;
  }

  return { headline: message, lines, action };
}

/** Detail context for generation denials: what was requested vs available. */
export function denialContextText(info: DenialInfo): string | null {
  const requested = numberOr(info.details?.requested, null);
  const balance = readBalance(info.details?.balance);
  if (requested === null || !balance) return null;
  const remaining = balance.remainingMinutes !== null ? `${balance.remainingMinutes} min` : balance.remainingCredits !== null ? `${balance.remainingCredits} credits` : null;
  if (remaining === null) return null;
  return `Requested about ${Math.ceil(requested / 60)} min · ${remaining} available.`;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function numberOr(v: unknown, fallback: number | null): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export interface BalanceView {
  remainingCredits: number | null;
  remainingMinutes: number | null;
  allowanceMinutes: number | null;
  used: number | null;
}

function readBalance(raw: unknown): BalanceView | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  const remainingCredits = numberOr(b.remaining, null);
  const used = numberOr(b.used, null);
  const allowance = numberOr(b.allowance, null);
  return {
    remainingCredits,
    remainingMinutes: remainingCredits !== null ? creditsToMinutes(remainingCredits) : null,
    allowanceMinutes: allowance !== null ? creditsToMinutes(allowance) : null,
    used,
  };
}

// ---------------------------------------------------------------------------
// Pricing page view model
// ---------------------------------------------------------------------------

/** The slice of the public plan projection the pricing page renders. */
export interface PublicPlanView {
  id: string;
  displayName: string;
  description: string;
  monthlyPriceUsd: number;
  annualPriceUsd: number | null;
  includedMinutes: number;
  voiceLimit: number;
  features: string[];
  futureFeatures: string[];
  recommended: boolean;
}

export interface PricingTierView {
  id: string;
  name: string;
  /** Display price: "Free", "$19.99" — formatted here, once. */
  price: string;
  description: string;
  minutes: number;
  voices: number;
  features: string[];
  futureFeatures: string[];
  recommended: boolean;
  /** M19 has no checkout: every CTA goes to registration, never to payment. */
  cta: { label: string; href: string };
}

/** Map a public plan to the pricing-page tier. Pure — testable in node. */
export function pricingTierView(plan: PublicPlanView): PricingTierView {
  return {
    id: plan.id,
    name: plan.displayName,
    price: plan.monthlyPriceUsd === 0 ? 'Free' : `$${plan.monthlyPriceUsd.toFixed(2)}`,
    description: plan.description,
    minutes: plan.includedMinutes,
    voices: plan.voiceLimit,
    features: plan.features,
    futureFeatures: plan.futureFeatures,
    recommended: plan.recommended,
    cta: plan.id === 'FREE' ? { label: 'Start for free', href: '/register' } : { label: 'Get started', href: '/register' },
  };
}

/**
 * From a caught error, the structured denial if it is one. Anything else
 * (network failures, 5xx, plain Errors) returns null so callers keep their
 * existing message handling — only genuine enforcement denials render as
 * quota/entitlement cards.
 */
export function asDenial(err: unknown): DenialInfo | null {
  const e = err as { name?: string; code?: string; message?: string; details?: unknown } | null;
  if (!e || e.name !== 'ApiClientError' || typeof e.code !== 'string') return null;
  return {
    code: e.code,
    message: e.message,
    details: (e.details && typeof e.details === 'object' ? e.details : undefined) as
      | Record<string, unknown>
      | undefined,
  };
}

/** Canonical plan id → display name (mirror of the catalogue's displayName). */
export function planLabel(planId: string): string {
  const LABELS: Record<string, string> = {
    FREE: 'Free',
    CREATOR: 'Creator',
    PRO: 'Pro',
    STUDIO: 'Studio',
    BUSINESS: 'Business',
  };
  return LABELS[planId] ?? planId;
}
