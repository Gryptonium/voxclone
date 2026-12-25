import Link from 'next/link';
import { CheckCircle2, Clock, Sparkles } from 'lucide-react';
import { SiteNav } from '@/components/site-nav';
import { Button } from '@/components/ui';
import { Reveal } from '@/components/reveal';
import { pricingTierView, type PricingTierView } from '@/lib/display';
import { publicPlans } from '@/lib/entitlements';

// ===========================================================================
// M19 — PRICING PAGE (Section Y)
//
// Renders the FIVE canonical plans with the exact catalogue display values
// served by GET /api/subscription/plans. There is no duplicated pricing
// constant anywhere in this file: tiers come from publicPlans() (the same
// server catalogue enforcement uses), mapped through the display layer.
//
// Truthfulness rules (Section Y / AC):
//   • Pro is the visibly recommended tier (catalogue priority).
//   • Future capabilities (API, team) render under "On the roadmap" and are
//     never presented as available today.
//   • There is NO checkout in M19 — every CTA navigates to registration and
//     nothing pretends to start a payment or change a plan.
//   • Annual billing appears only as a roadmap note; no annual price is
//     displayed because the catalogue has none (annualPriceUsd: null).
// ===========================================================================

export const dynamic = 'force-static';

function TierCard({ tier }: { tier: PricingTierView }) {
  return (
    <div
      className={
        tier.recommended
          ? 'card relative flex h-full flex-col border-signal-500/60 p-6 shadow-md ring-1 ring-signal-500/40'
          : 'card relative flex h-full flex-col p-6'
      }
    >
      {tier.recommended && (
        <p className="absolute -top-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-signal-500 px-3 py-1 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-ink-950">
          <Sparkles className="h-3 w-3" aria-hidden />
          Recommended
        </p>
      )}

      <h2 className="font-display text-lg font-bold tracking-tight text-ink-900 dark:text-paper-50">{tier.name}</h2>
      <p className="mt-1 min-h-10 text-sm text-ink-500 dark:text-paper-400">{tier.description}</p>

      <p className="mt-4 flex items-baseline gap-1.5">
        <span className="font-display text-4xl font-bold tracking-tight text-ink-900 dark:text-paper-50">
          {tier.price}
        </span>
        {tier.price !== 'Free' && (
          <span className="font-mono text-xs uppercase tracking-[0.12em] text-ink-400 dark:text-paper-500">/month</span>
        )}
      </p>

      <ul className="mt-5 flex flex-col gap-2 font-mono text-xs text-ink-700 dark:text-paper-200">
        <li className="flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-meter-500" aria-hidden />
          {tier.minutes.toLocaleString()} generation minutes / month
        </li>
        <li className="flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-meter-500" aria-hidden />
          {tier.voices} voice {tier.voices === 1 ? 'profile' : 'profiles'}
        </li>
      </ul>

      <ul className="mt-4 flex flex-1 flex-col gap-2 border-t pt-4">
        {tier.features.map((f) => (
          <li key={f} className="flex items-start gap-2 text-sm text-ink-700 dark:text-paper-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-meter-500" aria-hidden />
            {f}
          </li>
        ))}
        {tier.futureFeatures.length > 0 && (
          <li className="flex items-start gap-2 text-sm italic text-ink-400 dark:text-paper-500">
            <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            On the roadmap: {tier.futureFeatures.join(', ')}
          </li>
        )}
      </ul>

      <div className="mt-6">
        <Link href={tier.cta.href} className="block">
          <Button className="w-full" variant={tier.recommended ? 'primary' : 'secondary'}>
            {tier.cta.label}
          </Button>
        </Link>
      </div>
    </div>
  );
}

export default function PricingPage() {
  const tiers = publicPlans().map(pricingTierView);

  return (
    <div className="min-h-screen bg-paper-50 dark:bg-ink-950">
      <SiteNav />

      <section className="mx-auto max-w-6xl px-4 pb-20 pt-14">
        <div className="text-center">
          <p className="eyebrow mx-auto w-fit">Plans</p>
          <h1 className="font-display mt-2 text-3xl font-bold tracking-tight text-ink-900 sm:text-4xl dark:text-paper-50">
            Simple plans for every studio
          </h1>
          <p className="mx-auto mt-3 max-w-2xl text-ink-600 dark:text-paper-300">
            Every plan includes consent-gated voice cloning, clear AI labeling, and private storage. Start free —
            upgrade whenever your projects grow.
          </p>
        </div>

        <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-5" data-testid="pricing-tiers">
          {tiers.map((tier, i) => (
            <Reveal key={tier.id} delay={i * 70} className="h-full">
              <TierCard tier={tier} />
            </Reveal>
          ))}
        </div>

        <p className="mx-auto mt-10 max-w-2xl text-center text-sm text-ink-500 dark:text-paper-400">
          Plan changes today are administered by the VoxClone team. Self-serve checkout and annual billing are coming
          soon — this page never requests payment information.
        </p>
      </section>

      <footer className="border-t py-10 text-center text-sm text-ink-500 dark:text-paper-500">
        <p>
          VoxClone Studio · Consent-based AI voice cloning · Generated audio is AI-created
        </p>
        <p className="mt-2">
          <Link href="/register" className="font-medium underline">Create an account</Link> ·{' '}
          <Link href="/" className="font-medium underline">Back to home</Link>
        </p>
      </footer>
    </div>
  );
}
