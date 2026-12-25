import { requireUser } from '@/lib/auth';
import { handle, enforceRateLimit, userRateKey } from '@/lib/api';
import { getClientIp } from '@/lib/request';
import { getOwnedVoiceProfile } from '@/lib/services/voice';
import { buildSignedUrl } from '@/lib/signed-url';
import { RATE_LIMITS } from '@/lib/constants';
import { ApiError } from '@/lib/errors';

export const runtime = 'nodejs';

export async function GET(req: Request, ctx: { params: Promise<{ id: string; sampleId: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const { id, sampleId } = await ctx.params;
    const profile = await getOwnedVoiceProfile(dbUser.id, id);
    const sample = profile.samples.find((s) => s.id === sampleId);
    if (!sample) throw new ApiError(404, 'NOT_FOUND', 'Sample not found.');

    const ip = getClientIp(req);
    await enforceRateLimit('audio:download', userRateKey(dbUser.id, ip), RATE_LIMITS.AUDIO_DOWNLOAD.limit, RATE_LIMITS.AUDIO_DOWNLOAD.windowMs);

    const url = buildSignedUrl('/api/storage', sample.storageKey, dbUser.id, 15 * 60, {
      download: false,
      filename: sample.originalFilename,
    });
    // Relative Location so the browser resolves it against its own origin (a
    // host baked into an absolute URL breaks cookie delivery when the user is
    // on a different host than APP_URL, e.g. 127.0.0.1 vs localhost).
    return new Response(null, { status: 302, headers: { Location: url } });
  });
}
