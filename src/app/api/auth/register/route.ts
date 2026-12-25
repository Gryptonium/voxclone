import { prisma } from '@/lib/db';
import { hashPassword, createSession, rotateCsrfToken } from '@/lib/auth';
import { handle, json, created, parseBody, enforceRateLimit } from '@/lib/api';
import { registerSchema } from '@/lib/validation';
import { getClientIp } from '@/lib/request';
import { audit } from '@/lib/audit';
import { RATE_LIMITS } from '@/lib/constants';
import { ApiError } from '@/lib/errors';
import { log } from '@/lib/errors';
import { ensureSubscription } from '@/lib/subscription';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  return handle(async () => {
    const body = await parseBody(registerSchema, req);
    const ip = getClientIp(req);
    await enforceRateLimit('auth:register', ip, RATE_LIMITS.AUTH_REGISTER.limit, RATE_LIMITS.AUTH_REGISTER.windowMs);

    const existing = await prisma.user.findUnique({ where: { email: body.email } });
    if (existing) throw new ApiError(409, 'EMAIL_TAKEN', 'An account with this email already exists.');

    const passwordHash = await hashPassword(body.password);
    const user = await prisma.user.create({
      data: { email: body.email, name: body.name, passwordHash },
    });

    // M19 Section G: every new registration receives a FREE active
    // subscription immediately, so entitlements are valid from first login.
    await ensureSubscription(user.id);

    await createSession({ id: user.id, email: user.email, name: user.name });
    await rotateCsrfToken();
    await audit({ userId: user.id, action: 'auth.register', resourceType: 'user', resourceId: user.id, req });

    log('info', 'user registered', { userId: user.id.slice(0, 8) });
    return created({
      user: { id: user.id, email: user.email, name: user.name, createdAt: user.createdAt },
    });
  });
}
