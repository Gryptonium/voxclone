import { requireUser } from '@/lib/auth';
import { handle, json } from '@/lib/api';
import { getUsageSummary, listLedgerEntries } from '@/lib/subscription';
import { publicPlan } from '@/lib/entitlements';
import { getPlan } from '@/lib/plans';
import { getUsageRecord } from '@/lib/usage';

export const runtime = 'nodejs';

/**
 * GET /api/subscription — the authenticated user's subscription surface.
 *
 * Everything here is derived from the SAME centralized service the
 * enforcement paths use (mission Section V: the read surface must match what
 * enforcement actually does — the summary and the meters come from
 * getUsageSummary, and the feature lists come from the canonical catalogue's
 * sanitized projection, which routes apiAccess/teamSeats to futureFeatures
 * rather than advertising them as live).
 *
 * Private internals (provider price IDs, internal metadata, admin adjustment
 * bookkeeping fields) never leave the server.
 */
export async function GET(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const url = new URL(req.url);
    const ledgerLimit = Number(url.searchParams.get('ledgerLimit') ?? 10);
    const ledgerOperation = url.searchParams.get('operation');

    const summary = await getUsageSummary(dbUser.id);
    const plan = getPlan(summary.planId);

    // Ledger history: auditable recent events (kind, operation, multiplier,
    // reserved vs settled vs released) — the same append-only ledger the
    // accounting paths write.
    const entries = await listLedgerEntries({
      userId: dbUser.id,
      limit: Number.isFinite(ledgerLimit) ? ledgerLimit : 10,
      operation: (ledgerOperation === 'generation' ||
        ledgerOperation === 'preview' ||
        ledgerOperation === 'director_generation' ||
        ledgerOperation === 'mastering' ||
        ledgerOperation === 'adjustment' ||
        ledgerOperation === 'refund' ||
        ledgerOperation === 'admin_credit')
        ? ledgerOperation
        : undefined,
    });

    return json({
      subscription: {
        planId: summary.planId,
        status: summary.status,
        currentPeriodStart: summary.currentPeriodStart,
        currentPeriodEnd: summary.currentPeriodEnd,
        cancelAtPeriodEnd: summary.cancelAtPeriodEnd,
      },
      plan: publicPlan(plan),
      usage: {
        allowanceCredits: summary.allowanceCredits,
        adminAdjustmentCredits: summary.adminAdjustmentCredits,
        usedCredits: summary.usedCredits,
        remainingCredits: summary.remainingCredits,
        includedMinutes: summary.includedMinutes,
        usedMinutes: summary.usedMinutes,
        remainingMinutes: summary.remainingMinutes,
      },
      voices: summary.voices,
      // Storage where accurately measurable (M8 usage tracking).
      storage: await getUsageRecord(dbUser.id),
      ledger: entries.map((e) => ({
        id: e.id,
        operation: e.operation,
        engine: e.engine,
        generationId: e.generationId,
        jobId: e.jobId,
        estimatedCredits: e.estimatedCredits,
        reservedCredits: e.reservedCredits,
        settledCredits: e.settledCredits,
        releasedCredits: e.releasedCredits,
        durationSeconds: e.durationSeconds,
        multiplier: e.multiplier,
        status: e.status,
        metadata: e.metadata,
        createdAt: e.createdAt,
      })),
    });
  });
}
