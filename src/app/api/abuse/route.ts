import { prisma } from '@/lib/db';
import { getSessionUser } from '@/lib/auth';
import { handle, created, parseBody, enforceRateLimit } from '@/lib/api';
import { abuseSchema } from '@/lib/validation';
import { getClientIp } from '@/lib/request';
import { env } from '@/lib/env';
import { RATE_LIMITS } from '@/lib/constants';
import { ApiError } from '@/lib/errors';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  return handle(async () => {
    const body = await parseBody(abuseSchema, req);
    const ip = getClientIp(req);
    await enforceRateLimit('abuse:report', ip, RATE_LIMITS.ABUSE_REPORT.limit, RATE_LIMITS.ABUSE_REPORT.windowMs);

    const session = await getSessionUser();
    if (!session && !env.VOCLONE_ALLOW_ANONYMOUS_ABUSE_REPORTS) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to report abuse, or enable anonymous reports.');
    }
    if (!session && !body.email) {
      throw new ApiError(400, 'EMAIL_REQUIRED', 'Anonymous reports require a contact email.');
    }

    const report = await prisma.abuseReport.create({
      data: {
        reporterEmail: body.email || (session?.email ?? null),
        voiceProfileId: body.voiceProfileId ?? null,
        userId: session?.id ?? null,
        reason: body.reason,
        details: body.details || null,
        status: 'open',
      },
    });
    return created({ report: { id: report.id, status: report.status } });
  });
}
