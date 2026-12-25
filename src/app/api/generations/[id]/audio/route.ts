import { requireUser } from '@/lib/auth';
import { handle, enforceRateLimit, userRateKey } from '@/lib/api';
import { getClientIp } from '@/lib/request';
import { getOwnedGeneration, generationAudioUrl } from '@/lib/services/generation';
import { RATE_LIMITS } from '@/lib/constants';

export const runtime = 'nodejs';

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const generation = await getOwnedGeneration(dbUser.id, (await ctx.params).id);
    const ip = getClientIp(req);
    await enforceRateLimit('audio:download', userRateKey(dbUser.id, ip), RATE_LIMITS.AUDIO_DOWNLOAD.limit, RATE_LIMITS.AUDIO_DOWNLOAD.windowMs);

    const url = generationAudioUrl(generation, { download: new URL(req.url).searchParams.get('download') === '1' });
    // Relative Location: the browser resolves it against the origin it is
    // actually on, so the follow-up /api/storage request always carries the
    // session cookie. Building an absolute URL from req.url is unreliable (the
    // dev server can present a different host than the one the user hit),
    // which made the editor's audio fetch fail with a cross-origin redirect.
    return new Response(null, { status: 302, headers: { Location: url } });
  });
}
