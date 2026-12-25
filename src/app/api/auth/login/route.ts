import { prisma } from '@/lib/db';
import { verifyPassword, createSession, rotateCsrfToken } from '@/lib/auth';
import { handle, json, parseBody, enforceRateLimit } from '@/lib/api';
import { loginSchema } from '@/lib/validation';
import { getClientIp } from '@/lib/request';
import { audit } from '@/lib/audit';
import { RATE_LIMITS } from '@/lib/constants';
import { ApiError } from '@/lib/errors';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  return handle(async () => {
    const body = await parseBody(loginSchema, req);
    const ip = getClientIp(req);
    await enforceRateLimit('auth:login', `${ip}|${body.email}`, RATE_LIMITS.AUTH_LOGIN.limit, RATE_LIMITS.AUTH_LOGIN.windowMs);

    const user = await prisma.user.findUnique({ where: { email: body.email } });
    // passwordHash is null for accounts without a password (M19A Google-only
    // users). They fail through the SAME generic invalid-credentials path as
    // a wrong password — bcrypt never receives null and the response never
    // reveals which authentication methods an account has.
    const valid = user?.passwordHash ? await verifyPassword(body.password, user.passwordHash) : false;
    if (!user || !valid || user.deletedAt) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    await createSession({ id: user.id, email: user.email, name: user.name });
    await rotateCsrfToken();
    await audit({ userId: user.id, action: 'auth.login', resourceType: 'user', resourceId: user.id, req });

    return json({
      user: { id: user.id, email: user.email, name: user.name, createdAt: user.createdAt },
    });
  });
}
