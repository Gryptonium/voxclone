import { handle, json, requireAdminUser } from '@/lib/api';
import { prisma } from '@/lib/db';
import { currentPeriod } from '@/lib/usage';
import { balanceFor } from '@/lib/credits';
import { isPlanId } from '@/lib/plans';

export const runtime = 'nodejs';

export async function GET() {
  return handle(async () => {
    await requireAdminUser();

    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: {
            voiceProfiles: { where: { deletedAt: null } },
            generations: { where: { deletedAt: null } },
          },
        },
      },
    });

    const usageRows = await prisma.usageRecord.findMany({ where: { period: currentPeriod() } });
    const usageByUser = new Map(usageRows.map((r) => [r.userId, r]));

    // Per-user subscription summary for the admin list (one query, keyed).
    // remainingCredits uses the same balanceFor math as the enforcement
    // gates, so this view cannot drift from what the gates enforce.
    const subs = await prisma.subscription.findMany();
    const subByUser = new Map(subs.map((s) => [s.userId, s]));

    const asPlanId = (planId: string) => (isPlanId(planId) ? planId : 'FREE');

    return json({
      users: users.map((u) => {
        const sub = subByUser.get(u.id);
        const balance = sub
          ? balanceFor(asPlanId(sub.planId), sub.creditsUsed, sub.adminAdjustment)
          : null;
        return {
          id: u.id,
          email: u.email,
          name: u.name,
          role: u.role,
          createdAt: u.createdAt,
          deletedAt: u.deletedAt,
          profileCount: u._count.voiceProfiles,
          generationCount: u._count.generations,
          usage: {
            generations: usageByUser.get(u.id)?.generations ?? 0,
            audioSeconds: usageByUser.get(u.id)?.audioSeconds ?? 0,
            storageBytes: usageByUser.get(u.id)?.storageBytes ?? 0,
          },
          subscription: sub && balance
            ? {
                planId: sub.planId,
                status: sub.status,
                currentPeriodEnd: sub.currentPeriodEnd.toISOString(),
                remainingCredits: balance.remaining,
                usedCredits: balance.used,
                allowanceCredits: balance.allowance,
              }
            : null,
        };
      }),
    });
  });
}
