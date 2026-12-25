import { handle } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ApiError } from '@/lib/errors';
import { getOwnedVoiceProfile } from '@/lib/services/voice';

export const runtime = 'nodejs';

/**
 * Style audio endpoint — the voice engine does not support per-voice style
 * references. Returns 404 for any style request.
 */

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; style: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    await getOwnedVoiceProfile(dbUser.id, (await ctx.params).id);
    // The engine has no style library — always 404.
    throw new ApiError(404, 'NOT_FOUND', 'The voice engine does not support style references.');
  });
}
