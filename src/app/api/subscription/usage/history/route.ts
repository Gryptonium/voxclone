import { requireUser } from '@/lib/auth';
import { handle, json } from '@/lib/api';
import { listLedgerEntries } from '@/lib/subscription';
import type { BillableOperation } from '@/lib/credits';

export const runtime = 'nodejs';

const OPERATIONS: readonly string[] = [
  'generation',
  'preview',
  'director_generation',
  'mastering',
  'adjustment',
  'refund',
  'admin_credit',
];

/**
 * GET /api/subscription/usage/history — the user's own usage-ledger history.
 *
 * Chronological accounting trail: what ran, on which engine, with which
 * multiplier, and how many credits were reserved / settled / released.
 * Strictly per-user (own ledger only), mirrored from the append-only ledger.
 */
export async function GET(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const url = new URL(req.url);
    const limitParam = Number(url.searchParams.get('limit') ?? 50);
    const limit = Number.isFinite(limitParam) ? Math.min(100, Math.max(1, Math.trunc(limitParam))) : 50;
    const operationParam = url.searchParams.get('operation');
    const operation = operationParam && OPERATIONS.includes(operationParam)
      ? (operationParam as BillableOperation)
      : undefined;

    const entries = await listLedgerEntries({ userId: dbUser.id, limit, operation });

    return json({
      entries: entries.map((e) => ({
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
