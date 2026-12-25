import { handle, json, requireAuthedRequest } from '@/lib/api';
import { refreshVoiceProfileStatus } from '@/lib/services/voice';

export const runtime = 'nodejs';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    const profile = await refreshVoiceProfileStatus(dbUser.id, (await ctx.params).id, req);
    return json({ profile });
  });
}
