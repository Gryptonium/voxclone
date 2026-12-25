import { handle, json, ok, requireAdmin, requireAdminUser, parseBody } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { z } from 'zod';
import { isPlanId } from '@/lib/plans';
import { getUsageSummary, adminChangePlan, adminAdjustCredits } from '@/lib/subscription';

export const runtime = 'nodejs';

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('change_plan'), planId: z.string() }),
  z.object({
    action: z.literal('grant_credits'),
    deltaCredits: z
      .number()
      .int('Adjustment must be a whole number of credits.')
      .refine((n) => n !== 0, 'Adjustment must be non-zero.'),
    note: z.string().trim().max(500).optional(),
  }),
]);

/**
 * GET /api/admin/users/{id}/subscription — inspect a user's plan,
 * entitlements, and usage (admin test control, Section U).
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    // Read-only inspection follows the repo's admin convention (no CSRF on GET).
    await requireAdminUser();

    const target = await prisma.user.findUnique({ where: { id: (await ctx.params).id } });
    if (!target) throw new ApiError(404, 'NOT_FOUND', 'User not found.');

    const summary = await getUsageSummary(target.id);
    const recentLedger = await prisma.usageLedger.findMany({
      where: { userId: target.id },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });

    return json({
      user: { id: target.id, email: target.email, name: target.name, role: target.role },
      subscription: {
        planId: summary.planId,
        status: summary.status,
        currentPeriodStart: summary.currentPeriodStart,
        currentPeriodEnd: summary.currentPeriodEnd,
        cancelAtPeriodEnd: summary.cancelAtPeriodEnd,
      },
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
      recentLedger: recentLedger.map((e) => ({
        id: e.id,
        operation: e.operation,
        multiplier: e.multiplier,
        reservedCredits: e.reservedCredits,
        settledCredits: e.settledCredits,
        releasedCredits: e.releasedCredits,
        status: e.status,
        metadata: e.metadata,
        createdAt: e.createdAt,
      })),
    });
  });
}

/**
 * POST /api/admin/users/{id}/subscription — authorized plan administration
 * (Section U): change plan (audited ADJUSTMENT event) or grant/debit
 * adjustment credits (audited ADMIN_CREDIT event). Ordinary users can never
 * reach this; every mutation writes an auditable ledger event via the
 * centralized service helpers.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser: admin } = await requireAdmin(req);
    const body = await parseBody(actionSchema, req);

    const target = await prisma.user.findUnique({ where: { id: (await ctx.params).id } });
    if (!target) throw new ApiError(404, 'NOT_FOUND', 'User not found.');
    if (target.deletedAt) {
      throw new ApiError(409, 'ACCOUNT_REVOKED', 'This account is revoked and cannot be administered.');
    }

    if (body.action === 'change_plan') {
      if (!isPlanId(body.planId)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown plan id.');
      }
      const change = await adminChangePlan(target.id, body.planId, admin.id);
      await audit({
        userId: admin.id,
        action: 'admin.subscription_plan_changed',
        resourceType: 'subscription',
        resourceId: change.subscriptionId,
        req,
        metadata: { targetUserId: target.id, from: change.previousPlan, to: change.newPlan },
      });
      const summary = await getUsageSummary(target.id);
      return ok({
        previousPlan: change.previousPlan,
        newPlan: change.newPlan,
        summary,
      });
    }

    // grant_credits
    const result = await adminAdjustCredits(target.id, body.deltaCredits, admin.id, body.note);
    await audit({
      userId: admin.id,
      action: 'admin.subscription_credits_granted',
      resourceType: 'subscription',
      resourceId: target.id,
      req,
      metadata: { targetUserId: target.id, deltaCredits: body.deltaCredits, note: body.note ?? null },
    });
    const summary = await getUsageSummary(target.id);
    return ok({ adminAdjustmentCredits: result.adminAdjustment, summary });
  });
}
