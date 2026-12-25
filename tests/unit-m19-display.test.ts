/**
 * M19 UI display layer — pins the single owners of credit→minute conversion,
 * low-balance thresholds, structured-denial rendering copy, pricing-tier view
 * mapping, and (through the public catalogue) the exact Section A display
 * values the pricing page renders for all five plans.
 *
 * These are the pure layers beneath the Pricing page, the Dashboard usage
 * card, the Settings plan card, and the DenialCard component — node-env
 * testable, no DOM.
 */
import { describe, expect, it } from 'vitest';
import {
  creditsToMinutes,
  minutesToCredits,
  isLowBalance,
  denialView,
  denialContextText,
  asDenial,
  pricingTierView,
  planLabel,
  VIEW_PLANS_ACTION,
} from '@/lib/display';
import { publicPlans } from '@/lib/entitlements';
import type { ApiClientError } from '@/lib/client';

// A realistic ApiClientError-shaped object (the class is client-bundled; tests
// only rely on the structural contract asDenial matches).
function denialError(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): Error {
  const err = new Error(message) as Error & {
    name: string;
    status: number;
    code: string;
    details?: Record<string, unknown>;
  };
  err.name = 'ApiClientError';
  err.status = status;
  err.code = code;
  err.details = details;
  return err;
}

describe('credit ↔ minute display conversion', () => {
  it('converts credits to whole displayed minutes (1 credit = 1 second)', () => {
    expect(creditsToMinutes(600)).toBe(10);
    expect(creditsToMinutes(3600)).toBe(60);
    expect(creditsToMinutes(599)).toBe(9); // partial minutes floor
    expect(creditsToMinutes(0)).toBe(0);
  });

  it('converts minutes back to credits symmetrically', () => {
    expect(minutesToCredits(10)).toBe(600);
    expect(minutesToCredits(180)).toBe(10800);
  });
});

describe('low-balance thresholds (Section AA)', () => {
  it('does not warn while the remaining balance is high', () => {
    expect(isLowBalance(600, 600)).toBe(false);
    expect(isLowBalance(400, 600)).toBe(false); // 67% remaining
  });

  it('warns at 50%, 20%, 10%, and zero', () => {
    expect(isLowBalance(300, 600)).toBe(true); // 50%
    expect(isLowBalance(120, 600)).toBe(true); // 20%
    expect(isLowBalance(60, 600)).toBe(true); // 10%
    expect(isLowBalance(0, 600)).toBe(true);
  });
});

describe('structured denial rendering (Section Z)', () => {
  it('INSUFFICIENT_CREDITS: shows used/allowance minutes, remaining, reset, View Plans', () => {
    const view = denialView({
      code: 'INSUFFICIENT_CREDITS',
      message: 'Not enough generation credits.',
      details: { balance: { allowance: 600, used: 600, remaining: 0 } },
    });
    expect(view.headline).toBe('Not enough generation credits.');
    expect(view.lines.join(' ')).toContain('0 of 10 min');
    expect(view.lines.join(' ')).toContain('0 min remaining');
    expect(view.lines.join(' ')).toContain('resets');
    expect(view.action).toEqual(VIEW_PLANS_ACTION);
  });

  it('VOICE_LIMIT_REACHED: shows used/limit and View Plans', () => {
    const view = denialView({
      code: 'VOICE_LIMIT_REACHED',
      message: "You've reached the 1-voice limit of the Free plan.",
      details: { used: 1, limit: 1, currentPlan: 'FREE' },
    });
    expect(view.lines).toContain('Voice usage: 1 of 1 on your current plan.');
    expect(view.action).toEqual(VIEW_PLANS_ACTION);
  });

  it('PLAN_REQUIRED: states current plan vs required plan (e.g. Advanced Mastering → Pro)', () => {
    const view = denialView({
      code: 'PLAN_REQUIRED',
      message: 'Advanced mastering requires the Pro plan. Your current plan is Creator.',
      details: { requiredPlan: 'PRO', currentPlan: 'CREATOR' },
    });
    expect(view.lines.join(' ')).toContain('Current plan: Creator');
    expect(view.lines.join(' ')).toContain('Required: Pro');
    expect(view.action).toEqual(VIEW_PLANS_ACTION);
  });

  it('unknown codes keep the server message and the raw reason visible', () => {
    const view = denialView({ code: 'MYSTERY_CODE', message: 'Blocked.' });
    expect(view.headline).toBe('Blocked.');
    expect(view.lines).toContain('Reason: MYSTERY_CODE');
  });

  it('denialContextText renders requested-vs-available when both are present', () => {
    const text = denialContextText({
      code: 'INSUFFICIENT_CREDITS',
      details: { requested: 800, balance: { allowance: 600, used: 600, remaining: 0 } },
    });
    expect(text).toContain('14 min'); // ceil(800/60)
    expect(text).toContain('0 min');
  });

  it('asDenial matches only ApiClientError-shaped errors and keeps structured details', () => {
    const denial = asDenial(
      denialError(402, 'INSUFFICIENT_CREDITS', 'Not enough credits.', {
        balance: { allowance: 600, used: 542, remaining: 58 },
      }),
    );
    expect(denial).not.toBeNull();
    expect(denial!.code).toBe('INSUFFICIENT_CREDITS');
    expect(denial!.details).toEqual({
      balance: { allowance: 600, used: 542, remaining: 58 },
    });

    expect(asDenial(new Error('plain'))).toBeNull();
    expect(asDenial(null)).toBeNull();
    const notDenial = new Error('nope') as Error & { name: string };
    notDenial.name = 'TypeError';
    expect(asDenial(notDenial)).toBeNull();
  });

  it('type-level: a real ApiClientError satisfies the structural contract', async () => {
    // Compile-time assurance that asDenial's structural match tracks the real
    // class shape (status/code/message/details). Not executed in depth — the
    // class imports 'document'-free code paths only in types here.
    const mod = await import('@/lib/client');
    const real = new mod.ApiClientError(402, 'INSUFFICIENT_CREDITS', 'msg', { balance: { remaining: 0 } });
    const denial = asDenial(real);
    expect(denial?.code).toBe('INSUFFICIENT_CREDITS');
  });
});

describe('pricing tiers render catalogue truth for all five plans (Section Y)', () => {
  const tiers = publicPlans().map(pricingTierView);

  it('exactly five tiers in catalogue order', () => {
    expect(tiers.map((t) => t.id)).toEqual(['FREE', 'CREATOR', 'PRO', 'STUDIO', 'BUSINESS']);
  });

  it('displays the exact Section A prices and allowances', () => {
    expect(tiers.map((t) => t.price)).toEqual(['Free', '$9.99', '$19.99', '$39.99', '$79.99']);
    expect(tiers.map((t) => t.minutes)).toEqual([10, 60, 180, 500, 1200]);
    expect(tiers.map((t) => t.voices)).toEqual([1, 5, 15, 50, 100]);
  });

  it('Pro is the single visibly recommended tier', () => {
    expect(tiers.filter((t) => t.recommended).map((t) => t.id)).toEqual(['PRO']);
  });

  it('future capabilities never appear as available features', () => {
    for (const tier of tiers) {
      expect(tier.features).not.toContain('API access');
      expect(tier.features).not.toContain('Team workspaces');
      for (const f of tier.futureFeatures) {
        expect(['API access', 'Team workspaces']).toContain(f);
        expect(tier.features).not.toContain(f);
      }
    }
    // Business carries both as roadmap-only.
    const business = tiers.find((t) => t.id === 'BUSINESS')!;
    expect(business.futureFeatures).toEqual(expect.arrayContaining(['API access', 'Team workspaces']));
  });

  it('no M19 CTA pretends checkout exists — all go to registration', () => {
    for (const tier of tiers) {
      expect(tier.cta.href).toBe('/register');
      expect(['Start for free', 'Get started']).toContain(tier.cta.label);
    }
  });

  it('annual billing is never displayed while the catalogue has no annual price', () => {
    const plans = publicPlans();
    expect(plans.every((p) => p.annualPriceUsd === null)).toBe(true);
    // The tier view carries no annual field to render at all.
    for (const tier of tiers) expect('annualPriceUsd' in tier).toBe(false);
  });
});

describe('plan display labels', () => {
  it('maps canonical ids to catalogue display names', () => {
    expect(planLabel('FREE')).toBe('Free');
    expect(planLabel('PRO')).toBe('Pro');
    expect(planLabel('BUSINESS')).toBe('Business');
    expect(planLabel('SOMETHING_ELSE')).toBe('SOMETHING_ELSE');
  });
});
