'use client';

import Link from 'next/link';
import { CreditCard, Gauge, Mic2, Sparkles } from 'lucide-react';
import { formatDate, useApi } from '@/lib/client';
import { Badge, Button, Card, Progress, Spinner, cn } from '@/components/ui';
import { creditsToMinutes, isLowBalance, planLabel } from '@/lib/display';

// ===========================================================================
// M19 — DASHBOARD SUBSCRIPTION USAGE CARD (Section W)
//
// Communicates the mission's dashboard contract: current plan, generation
// usage (used / included, remaining), voice usage (used / limit), and the
// usage reset date — all read from the canonical subscription surface, with
// the minutes conversion owned by the display layer. Wording says "usage
// resets" (truthful for a Free plan with no renewal), never "renews".
// ===========================================================================

interface SubscriptionRead {
  subscription: {
    planId: string;
    status: string;
    currentPeriodEnd: string;
    cancelAtPeriodEnd: boolean;
  };
  usage: {
    allowanceCredits: number;
    usedCredits: number;
    remainingCredits: number;
    includedMinutes: number;
    usedMinutes: number;
    remainingMinutes: number;
  };
  voices: { used: number; limit: number };
}

export function SubscriptionUsageCard({ className }: { className?: string }) {
  const { data, loading } = useApi<SubscriptionRead>('/api/subscription');

  if (loading) {
    return (
      <Card className={cn('flex items-center justify-center p-6', className)}>
        <Spinner />
      </Card>
    );
  }
  if (!data) return null;

  const { usage, voices } = data;
  const usedMinutes = usage.usedCredits !== 0 ? creditsToMinutes(usage.usedCredits) : 0;
  const includedMinutes = usage.includedMinutes;
  const low = isLowBalance(usage.remainingCredits, usage.allowanceCredits);
  const usagePct = includedMinutes > 0 ? Math.min(100, Math.round((usedMinutes / includedMinutes) * 100)) : 0;
  const voicePct = voices.limit > 0 ? Math.min(100, Math.round((voices.used / voices.limit) * 100)) : 0;

  return (
    <Card className={cn('flex flex-col gap-5 p-6', className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-ink-200 bg-ink-950 text-signal-400 dark:border-ink-700">
            <CreditCard className="h-5 w-5" aria-hidden />
          </span>
          <div>
            <p className="font-display text-lg font-bold tracking-tight">{planLabel(data.subscription.planId)} plan</p>
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">
              Current plan
            </p>
          </div>
        </div>
        <Badge tone={data.subscription.status === 'active' ? 'green' : 'amber'}>{data.subscription.status}</Badge>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        {/* Generation allowance */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <Sparkles className="h-4 w-4 text-meter-500" aria-hidden />
              Generation
            </p>
            <p className="font-mono text-xs text-ink-600 dark:text-paper-300">
              {usedMinutes} / {includedMinutes} min
            </p>
          </div>
          <Progress value={usagePct} label="Generation allowance used" />
          <p className="font-mono text-[11px] text-ink-500 dark:text-paper-400">
            {usage.remainingMinutes} min remaining
          </p>
        </div>

        {/* Voice allowance */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <Mic2 className="h-4 w-4 text-signal-500" aria-hidden />
              Voices
            </p>
            <p className="font-mono text-xs text-ink-600 dark:text-paper-300">
              {voices.used} / {voices.limit}
            </p>
          </div>
          <Progress value={voicePct} label="Voice allowance used" />
          <p className="font-mono text-[11px] text-ink-500 dark:text-paper-400">
            {Math.max(0, voices.limit - voices.used)} more available on this plan
          </p>
        </div>
      </div>

      {/* Low-balance warning: non-blocking (Section AA) — informational only. */}
      {low && usage.remainingCredits > 0 && (
        <p
          role="status"
          className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 dark:border-amber-900/60 dark:bg-amber-900/20 dark:text-amber-300"
        >
          <Gauge className="h-3.5 w-3.5 shrink-0" aria-hidden />
          Included allowance is running low — usage resets at the start of the next period.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">
          Usage resets: {formatDate(data.subscription.currentPeriodEnd)}
        </p>
        <Link href="/pricing">
          <Button variant="secondary" size="sm">
            View plans
          </Button>
        </Link>
      </div>
    </Card>
  );
}
