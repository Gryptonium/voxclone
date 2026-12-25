import { requireUser } from '@/lib/auth';
import { handle, json, created, parseBody, requireAuthedRequest, enforceRateLimit, userRateKey } from '@/lib/api';
import { createVoiceSchema } from '@/lib/validation';
import { getClientIp } from '@/lib/request';
import { createVoiceProfile, listVoiceProfiles } from '@/lib/services/voice';
import { RATE_LIMITS } from '@/lib/constants';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const ip = getClientIp(req);
    await enforceRateLimit('voices:list', userRateKey(dbUser.id, ip), RATE_LIMITS.VOICES_CREATE.limit * 10, 60 * 60 * 1000);
    const profiles = await listVoiceProfiles(dbUser.id);
    return json({ profiles });
  });
}

export async function POST(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    const body = await parseBody(createVoiceSchema, req);
    const ip = getClientIp(req);
    await enforceRateLimit('voices:create', userRateKey(dbUser.id, ip), RATE_LIMITS.VOICES_CREATE.limit, RATE_LIMITS.VOICES_CREATE.windowMs);

    const profile = await createVoiceProfile(dbUser.id, body, req);
    return created({ profile });
  });
}
