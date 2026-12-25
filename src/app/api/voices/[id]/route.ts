import { requireUser } from '@/lib/auth';
import { handle, json, noContent, requireAuthedRequest } from '@/lib/api';
import { getOwnedVoiceProfile, deleteVoiceProfile } from '@/lib/services/voice';
import { ApiError } from '@/lib/errors';

export const runtime = 'nodejs';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const profile = await getOwnedVoiceProfile(dbUser.id, (await ctx.params).id);
    return json({ profile });
  });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    if (!(await ctx.params).id) throw new ApiError(400, 'BAD_REQUEST', 'Missing voice profile id.');
    await deleteVoiceProfile(dbUser.id, (await ctx.params).id, req);
    return noContent();
  });
}
