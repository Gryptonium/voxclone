import { handle, json, noContent } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { getOwnedVoiceProfile } from '@/lib/services/voice';

export const runtime = 'nodejs';

/**
 * Style detail endpoints — the voice engine does not support per-voice style
 * references. These routes return empty/no-op results for compatibility.
 */

export async function PATCH(_req: Request, ctx: { params: Promise<{ id: string; style: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    await getOwnedVoiceProfile(dbUser.id, (await ctx.params).id);
    // The engine has no style library — return empty.
    return json({ styles: [], note: 'The voice engine does not support style references.' });
  });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string; style: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    await getOwnedVoiceProfile(dbUser.id, (await ctx.params).id);
    // The engine has no style library — no-op.
    return noContent();
  });
}
