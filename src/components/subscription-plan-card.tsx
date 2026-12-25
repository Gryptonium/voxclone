'use client';

import Link from 'next/link';
import { CreditCard, Database, FileText, Mic2, Sparkles } from 'lucide-react';
import { formatBytes, formatDate, formatDateTime, useApi } from '@/lib/client';
import { Badge, Button, Card, Progress, Spinner, cn } from '@/components/ui';
import { creditsToMinutes, isLowBalance, planLabel } from '@/lib/display';

// ===========================================================================
// M19 — ACCOUNT / PLAN SURFACE (Section X)
//
// Settings-area card showing current plan, status, period, the credit balance
// displayed as minutes (conversion owned by the display layer), voice and
// storage meters, and recent auditable ledger history. Reads only the
// canonical /api/subscription surface — no client-side entitlement math.
// ===========================================================================

interface LedgerEntry {
  id: string;
  operation: string;
  engine: string | null;
  estimatedCredits: number;
  reservedCredits: number;
  settledCredits: number;
  releasedCredits: number;
  durationSeconds: number | null;
  multiplier: number | null;
  status: string;
  createdAt: string;
}

interface SubscriptionRead {
  subscription: {
    planId: string;
    status: string;
    currentPeriodStart: string;
    currentPeriodEnd: string;
    cancelAtPeriodEnd: boolean;
  };
  plan: {
    id: string;
    displayName: string;
    description: string;
    includedMinutes: number;
    voiceLimit: number;
    monthlyPriceUsd: number;
  };
  usage: {
    allowanceCredits: number;
    adminAdjustmentCredits: number;
    usedCredits: number;
    remainingCredits: number;
    includedMinutes: number;
    usedMinutes: number;
    remainingMinutes: number;
  };
  voices: { used: number; limit: number };
  storage: { storageBytes: number; storageQuotaBytes: number };
  ledger: LedgerEntry[];
}

const OPERATION_LABELS: Record<string, string> = {
  generation: 'Generation',
  preview: 'Preview',
  director_generation: 'Director',
  mastering: 'Mastering',
  adjustment: 'Adjustment',
  refund: 'Refund',
  admin_credit: 'Admin credit',
};

export function SubscriptionPlanCard({ className }: { className?: string }) {
  const { data, loading } = useApi<SubscriptionRead>('/api/subscription');

  if (loading) {
    return (
      <Card className={cn('flex items-center justify-center p-6', className)}>
        <Spinner />
      </Card>
    );
  }
  if (!data) return null;

  const { subscription, usage, voices, storage, ledger } = data;
  const usedMinutes = usage.usedCredits !== 0 ? creditsToMinutes(usage.usedCredits) : 0;
  const includedMinutes = usage.includedMinutes;
  const usagePct = includedMinutes > 0 ? Math.min(100, Math.round((usedMinutes / includedMinutes) * 100)) : 0;
  const voicePct = voices.limit > 0 ? Math.min(100, Math.round((voices.used / voices.limit) * 100)) : 0;
  const storagePct =
    storage.storageQuotaBytes > 0
      ? Math.min(100, Math.round((storage.storageBytes / storage.storageQuotaBytes) * 100))
      : 0;
  const low = isLowBalance(usage.remainingCredits, usage.allowanceCredits);

  return (
    <Card className={cn('flex flex-col gap-5 p-6', className)}>
      {/* Plan identity */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-ink-200 bg-ink-950 text-signal-400 dark:border-ink-700">
            <CreditCard className="h-5 w-5" aria-hidden />
          </span>
          <div>
            <p className="font-display text-lg font-bold tracking-tight">{planLabel(subscription.planId)} plan</p>
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">
              {subscription.status === 'active' ? 'Active subscription' : `Subscription ${subscription.status}`}
            </p>
          </div>
        </div>
        <Link href="/pricing">
          <Button variant="secondary" size="sm">
            View plans
          </Button>
        </Link>
      </div>

      {/* Meters */}
      <div className="grid gap-5 sm:grid-cols-3">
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
            Plan limit {voices.limit} voice{voices.limit === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <Database className="h-4 w-4 text-signal-500" aria-hidden />
              Storage
            </p>
            <p className="font-mono text-xs text-ink-600 dark:text-paper-300">{formatBytes(storage.storageBytes)}</p>
          </div>
          <Progress value={storagePct} label="Storage used" />
          <p className="font-mono text-[11px] text-ink-500 dark:text-paper-400">
            of {formatBytes(storage.storageQuotaBytes)}
          </p>
        </div>
      </div>

      {low && usage.remainingCredits > 0 && (
        <p
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 dark:border-amber-900/60 dark:bg-amber-900/20 dark:text-amber-300"
        >
          Included allowance is running low — usage resets {formatDate(subscription.currentPeriodEnd)}.
        </p>
      )}

      <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">
        Current period: {formatDate(subscription.currentPeriodStart)} – {formatDate(subscription.currentPeriodEnd)} ·
        usage resets {formatDate(subscription.currentPeriodEnd)}
      </p>

      {/* Recent ledger */}
      <div className="border-t pt-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <FileText className="h-4 w-4 text-ink-500 dark:text-paper-400" aria-hidden />
            Recent usage activity
          </h3>
          {ledger.length > 0 && (
            <Link
              href="/settings"
              className="font-mono text-xs font-medium uppercase tracking-[0.14em] text-signal-600 hover:underline dark:text-signal-400"
            >
              Audited ledger
            </Link>
          )}
        </div>
        {ledger.length === 0 ? (
          <p className="text-sm text-ink-500 dark:text-paper-400">
            No usage yet this period. Generation, preview, and mastering activity appears here.
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {ledger.slice(0, 5).map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{OPERATION_LABELS[e.operation] ?? e.operation}</p>
                  <p className="font-mono text-[11px] text-ink-500 dark:text-paper-400">
                    {formatDateTime(e.createdAt)}
                    {e.engine ? ` · ${e.engine}` : ''}
                    {e.durationSeconds ? ` · ${e.durationSeconds.toFixed(1)}s` : ''}
                    {e.multiplier !== null && e.multiplier !== undefined ? ` · ×${e.multiplier}` : ''}
                  </p>
                </div>
                <Badge tone={ledgerTone(e.status, e.settledCredits)}>{ledgerCharge(e)}</Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function ledgerCharge(e: LedgerEntry): string {
  if (e.status === 'released') return 'released';
  if (e.settledCredits > 0) return `${e.settledCredits} credit${e.settledCredits === 1 ? '' : 's'}`;
  return 'no charge';
}

function ledgerTone(status: string, settled: number): 'green' | 'gray' | 'amber' {
  if (status === 'released') return 'gray';
  if (settled > 0) return 'amber';
  return 'green';
}
