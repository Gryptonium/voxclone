import { requireUser } from '@/lib/auth';
import { handle, json, created, requireAuthedRequest, enforceRateLimit, userRateKey } from '@/lib/api';
import { getClientIp } from '@/lib/request';
import { getOwnedVoiceProfile, addVoiceSample } from '@/lib/services/voice';
import { RATE_LIMITS } from '@/lib/constants';
import { ApiError } from '@/lib/errors';

export const runtime = 'nodejs';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const profile = await getOwnedVoiceProfile(dbUser.id, (await ctx.params).id);
    return json({ samples: profile.samples });
  });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    const ip = getClientIp(req);
    await enforceRateLimit('samples:upload', userRateKey(dbUser.id, ip), RATE_LIMITS.SAMPLES_UPLOAD.limit, RATE_LIMITS.SAMPLES_UPLOAD.windowMs);

    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      throw new ApiError(400, 'INVALID_MULTIPART', 'Request must be multipart/form-data.');
    }
    const file = form.get('file');
    if (!file || typeof (file as File).arrayBuffer !== 'function') {
      throw new ApiError(400, 'MISSING_FILE', 'No file was uploaded (expected field "file").');
    }
    const uploaded = file as File;
    if (uploaded.size === 0) throw new ApiError(400, 'EMPTY_FILE', 'The uploaded file is empty.');

    const buffer = Buffer.from(await uploaded.arrayBuffer());
    // Advisory quality report (duration, loudness, clipping) is computed and
    // stored inside addVoiceSample — never blocks the upload; bad samples
    // fail at generation time with a clear error.
    const { sample, quality } = await addVoiceSample(
      dbUser.id,
      (await ctx.params).id,
      { filename: uploaded.name || 'recording', mime: uploaded.type || 'application/octet-stream', buffer },
      req
    );
    return created({ sample, quality });
  });
}
