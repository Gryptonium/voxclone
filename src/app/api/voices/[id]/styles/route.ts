import { handle, json } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { getOwnedVoiceProfile } from '@/lib/services/voice';

export const runtime = 'nodejs';

/**
 * Style library endpoints — the voice engine does not support per-voice style
 * references. These routes return empty results for compatibility.
 */

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    await getOwnedVoiceProfile(dbUser.id, (await ctx.params).id);
    // The engine has no style library — return empty.
    return json({ styles: [] });
  });
}

export async function POST() {
  return handle(async () => {
    // The engine does not support style references.
    return json({ styles: [], note: 'The voice engine does not support style references.' });
  });
}
