import { requireUser } from '@/lib/auth';
import { handle, json, created, parseBody, requireAuthedRequest } from '@/lib/api';
import { consentSchema } from '@/lib/validation';
import { getOwnedVoiceProfile, recordConsent } from '@/lib/services/voice';

export const runtime = 'nodejs';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const profile = await getOwnedVoiceProfile(dbUser.id, (await ctx.params).id);
    return json({ consent: profile.consent ?? null });
  });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    const body = await parseBody(consentSchema, req);
    await recordConsent(dbUser.id, (await ctx.params).id, body, req);
    const profile = await getOwnedVoiceProfile(dbUser.id, (await ctx.params).id);
    return created({ consent: profile.consent ?? null });
  });
}
