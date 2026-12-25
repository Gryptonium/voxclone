/**
 * M19 unit tests — the pure layers of the subscription/accounting foundation:
 *
 *   1. canonical plan catalogue integrity (five plans, exact display values,
 *      M20 provider hooks present, no plan id escapes the catalogue)
 *   2. entitlement matrix resolution (feature allow/deny, engine
 *      allow/deny/unauthorized, voice limits, truthful FUTURE classification)
 *   3. credit math (1 base credit = 1 second, estimation, charge rounding,
 *      multipliers, balance math)
 */
import { describe, expect, it } from 'vitest';
import {
  PLANS,
  PLAN_IDS,
  listPlans,
  getPlan,
  isPlanId,
  creditsToMinutes,
  minutesToCredits,
  BASE_CREDIT_SECONDS,
} from '@/lib/plans';
import {
  publicPlans,
  publicPlan,
  checkFeature,
  checkEngine,
  checkVoiceLimit,
  minimumPlanFor,
  statusEntitled,
} from '@/lib/entitlements';
import {
  OPERATION_MULTIPLIERS,
  estimateCredits,
  chargeCredits,
  balanceFor,
  multiplierFor,
  CHARS_PER_ESTIMATED_SECOND,
} from '@/lib/credits';

// ===========================================================================
// 1. Canonical plan catalogue
// ===========================================================================

describe('M19 plan catalogue', () => {
  it('exposes exactly five canonical plans in upgrade order', () => {
    expect(PLAN_IDS).toEqual(['FREE', 'CREATOR', 'PRO', 'STUDIO', 'BUSINESS']);
    expect(listPlans()).toHaveLength(5);
  });

  it('carries the exact M19 display values', () => {
    expect(PLANS.FREE.monthlyPriceUsd).toBe(0);
    expect(PLANS.CREATOR.monthlyPriceUsd).toBe(9.99);
    expect(PLANS.PRO.monthlyPriceUsd).toBe(19.99);
    expect(PLANS.STUDIO.monthlyPriceUsd).toBe(39.99);
    expect(PLANS.BUSINESS.monthlyPriceUsd).toBe(79.99);

    expect(PLANS.FREE.entitlements.monthlyBaseCredits).toBe(600); // 10 min
    expect(PLANS.CREATOR.entitlements.monthlyBaseCredits).toBe(3600); // 60 min
    expect(PLANS.PRO.entitlements.monthlyBaseCredits).toBe(10800); // 180 min
    expect(PLANS.STUDIO.entitlements.monthlyBaseCredits).toBe(30000); // 500 min
    expect(PLANS.BUSINESS.entitlements.monthlyBaseCredits).toBe(72000); // 1200 min

    expect(PLANS.FREE.entitlements.voiceLimit).toBe(1);
    expect(PLANS.CREATOR.entitlements.voiceLimit).toBe(5);
    expect(PLANS.PRO.entitlements.voiceLimit).toBe(15);
    expect(PLANS.STUDIO.entitlements.voiceLimit).toBe(50);
    expect(PLANS.BUSINESS.entitlements.voiceLimit).toBe(100);
  });

  it('converts credits and minutes both ways (1 credit = 1 second)', () => {
    expect(BASE_CREDIT_SECONDS).toBe(1);
    expect(creditsToMinutes(600)).toBe(10);
    expect(creditsToMinutes(72000)).toBe(1200);
    expect(minutesToCredits(180)).toBe(10800);
    expect(creditsToMinutes(minutesToCredits(60))).toBe(60);
  });

  it('reserves nullable M20 provider price-ID hooks on every plan', () => {
    for (const plan of listPlans()) {
      expect(plan.providerPriceIds.monthly).toBeNull();
      expect(plan.providerPriceIds.annual).toBeNull();
    }
    // Annual display prices are placeholders — not offered in M19.
    for (const plan of listPlans()) {
      expect(plan.annualPriceUsd).toBeNull();
    }
  });

  it('rejects unknown plan ids and resolves known ones', () => {
    expect(isPlanId('PRO')).toBe(true);
    expect(isPlanId('ULTIMATE')).toBe(false);
    expect(() => getPlan('ULTIMATE')).toThrow(/Unknown plan id/);
    expect(getPlan('FREE').id).toBe('FREE');
  });

  it('keeps removed engines entirely out of the catalogue (Pocket-only, v1.2.0)', () => {
    for (const plan of listPlans()) {
      // Chatterbox and OBI are removed from the runtime: they can be neither
      // granted nor denied because they no longer exist in the catalogue.
      expect(Object.keys(plan.entitlements.engines)).toEqual(['pocket']);
      expect(plan.entitlements.features).not.toHaveProperty('chatterbox');
      expect(plan.entitlements.features).not.toHaveProperty('obi');
    }
    // F5 is retired (M13): the catalogue has no f5tts engine concept at all.
    expect(Object.keys(PLANS.FREE.entitlements.engines)).not.toContain('f5tts');
  });

  it('classifies non-existent product surfaces as FUTURE, never as included', () => {
    for (const plan of listPlans()) {
      // No API/team functionality exists in the repo — metadata only.
      expect(plan.entitlements.features.apiAccess).toBe('future');
      expect(plan.entitlements.features.teamSeats).toBe('future');
    }
    // Public projection must push those into futureFeatures, not features.
    const business = publicPlan(PLANS.BUSINESS);
    expect(business.features).not.toContain('API access');
    expect(business.features).not.toContain('Team workspaces');
    expect(business.futureFeatures).toContain('API access');
    expect(business.futureFeatures).toContain('Team workspaces');
  });

  it('sanitized public projection never leaks provider price IDs or priority internals', () => {
    const pub = publicPlans() as unknown as Array<Record<string, unknown>>;
    for (const p of pub) {
      expect(Object.keys(p)).not.toContain('providerPriceIds');
      expect(Object.keys(p)).not.toContain('entitlements');
      expect(p.recommended).toBe(p.id === 'PRO'); // Pro is the recommended tier
    }
    expect(pub.find((p) => p.id === 'PRO')?.recommended).toBe(true);
    expect(pub.find((p) => p.id === 'FREE')?.recommended).toBe(false);
  });
});

// ===========================================================================
// 2. Entitlement matrix
// ===========================================================================

describe('M19 entitlement matrix', () => {
  it('allows included features and denies excluded ones with PLAN_REQUIRED', () => {
    const free = { planId: 'FREE' as const, status: 'active' };
    expect(checkFeature(free, 'pocket').allowed).toBe(true);
    expect(checkFeature(free, 'preview').allowed).toBe(true);
    expect(checkFeature(free, 'studio').allowed).toBe(true);

    const mp3 = checkFeature(free, 'mp3Export');
    expect(mp3.allowed).toBe(false);
    expect(mp3.reason).toBe('PLAN_REQUIRED');
    expect(mp3.requiredPlan).toBe('CREATOR');
    expect(mp3.message).toContain('Creator');

    const mastering = checkFeature(free, 'masteringStandard');
    expect(mastering.reason).toBe('PLAN_REQUIRED');
    expect(mastering.requiredPlan).toBe('CREATOR');
  });

  it('graduates features by tier: Creator < Pro', () => {
    const creator = { planId: 'CREATOR' as const, status: 'active' };
    expect(checkFeature(creator, 'mp3Export').allowed).toBe(true);
    expect(checkFeature(creator, 'masteringStandard').allowed).toBe(true);
    expect(checkFeature(creator, 'masteringAdvanced').allowed).toBe(false);

    const pro = { planId: 'PRO' as const, status: 'active' };
    expect(checkFeature(pro, 'masteringAdvanced').allowed).toBe(true);
    expect(checkFeature(pro, 'courseWorkflow').allowed).toBe(true);
    expect(checkFeature(pro, 'batchGeneration').allowed).toBe(false);

    const studioPlan = { planId: 'STUDIO' as const, status: 'active' };
    expect(checkFeature(studioPlan, 'batchGeneration').allowed).toBe(true);
  });

  it('derives required plans from catalogue truth, not hardcoded strings', () => {
    expect(minimumPlanFor('masteringAdvanced')).toBe('PRO');
    expect(minimumPlanFor('batchGeneration')).toBe('STUDIO');
    expect(minimumPlanFor('mp3Export')).toBe('CREATOR');
    expect(minimumPlanFor('courseWorkflow')).toBe('PRO');
  });

  it('denies every engine/feature check for inactive subscriptions', () => {
    const inactive = { planId: 'BUSINESS' as const, status: 'cancelled' };
    expect(checkFeature(inactive, 'studio').allowed).toBe(false);
    expect(checkFeature(inactive, 'studio').reason).toBe('SUBSCRIPTION_INACTIVE');
    expect(checkEngine(inactive, 'pocket').reason).toBe('SUBSCRIPTION_INACTIVE');
    expect(checkVoiceLimit(inactive, 0).reason).toBe('SUBSCRIPTION_INACTIVE');
    expect(statusEntitled('cancelled')).toBe(false);
    expect(statusEntitled('expired')).toBe(false);
    expect(statusEntitled('paused')).toBe(false);
    expect(statusEntitled('past_due')).toBe(false);
    expect(statusEntitled('active')).toBe(true);
    expect(statusEntitled('trialing')).toBe(true);
  });

  it('allows pocket on every plan and denies removed/unknown engines fail-closed', () => {
    const free = { planId: 'FREE' as const, status: 'active' };
    expect(checkEngine(free, 'pocket').allowed).toBe(true);

    // Removed engines deny fail-closed at the entitlement layer too (defense
    // in depth behind the 400 the schema already returns).
    for (const engine of ['chatterbox', 'obi']) {
      for (const planId of PLAN_IDS) {
        const decision = checkEngine({ planId, status: 'active' }, engine);
        expect(decision.allowed).toBe(false);
        expect(decision.reason).toBe('ENGINE_NOT_INCLUDED');
      }
    }
    // Unknown engines are denied outright.
    expect(checkEngine(free, 'f5tts').allowed).toBe(false);
    expect(checkEngine(free, 'no-such-engine').allowed).toBe(false);
  });

  it('enforces voice limits with structured denials and correct counts', () => {
    const free = { planId: 'FREE' as const, status: 'active' };
    expect(checkVoiceLimit(free, 0).allowed).toBe(true);
    expect(checkVoiceLimit(free, 1).allowed).toBe(false);
    const denied = checkVoiceLimit(free, 1);
    expect(denied.reason).toBe('VOICE_LIMIT_REACHED');
    expect(denied.details).toMatchObject({ used: 1, limit: 1 });

    // Downgrade case: 15 voices on Creator — creation denied, nothing deleted.
    const creator = { planId: 'CREATOR' as const, status: 'active' };
    expect(checkVoiceLimit(creator, 15).allowed).toBe(false);
    expect(checkVoiceLimit(creator, 4).allowed).toBe(true);
  });
});

// ===========================================================================
// 3. Credit math
// ===========================================================================

describe('M19 credit accounting policy', () => {
  it('documents the initial development multipliers and keeps them centralized', () => {
    expect(OPERATION_MULTIPLIERS.generation).toBe(1);
    expect(OPERATION_MULTIPLIERS.preview).toBe(0.2);
    expect(OPERATION_MULTIPLIERS.director_generation).toBe(1);
    expect(OPERATION_MULTIPLIERS.mastering).toBe(0); // zero until benchmarked
    expect(multiplierFor('generation')).toBe(1);
  });

  it('estimates from character count with the documented predictor', () => {
    expect(CHARS_PER_ESTIMATED_SECOND).toBe(14);
    // 140 chars → 10 s → 10 credits at multiplier 1.
    expect(estimateCredits('generation', 140)).toBe(10);
    // Rounding up: 141 chars → 11 s.
    expect(estimateCredits('generation', 141)).toBe(11);
    // Floor at one credit-second.
    expect(estimateCredits('generation', 1)).toBe(1);
  });

  it('applies the preview multiplier to estimates', () => {
    // 140 chars → 10 s × 0.2 = 2 credits.
    expect(estimateCredits('preview', 140)).toBe(2);
  });

  it('charges actual duration with half-up rounding and a one-credit floor', () => {
    expect(chargeCredits('generation', 10.4)).toBe(10);
    expect(chargeCredits('generation', 10.5)).toBe(11);
    expect(chargeCredits('generation', 0.4)).toBe(1); // floor
  });

  it('balance math never goes negative and includes admin adjustments', () => {
    expect(balanceFor('FREE', 0)).toEqual({ allowance: 600, used: 0, remaining: 600 });
    expect(balanceFor('FREE', 600).remaining).toBe(0);
    expect(balanceFor('FREE', 700).remaining).toBe(0); // clamped
    expect(balanceFor('PRO', 0, 500)).toEqual({ allowance: 11300, used: 0, remaining: 11300 });
    // Negative adjustments never reduce the allowance itself.
    expect(balanceFor('PRO', 0, -500).allowance).toBe(10800);
  });
});
