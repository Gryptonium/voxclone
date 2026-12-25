import { handle, json, parseBody, requireAuthedRequest } from '@/lib/api';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { VOICE_STATUS } from '@/lib/constants';
import { generateDirectorSegment } from '@/lib/director/generation';
import type { DirectorSegment } from '@/lib/director/types';
import { requireNodeRuntime } from '@/lib/runtime';

export const runtime = 'nodejs';

const segmentSchema = z.object({
  segment: z.object({
    id: z.number(),
    text: z.string().min(1),
    purpose: z.string(),
    tone: z.string(),
    speed: z.number().min(0.5).max(1.5),
    energy: z.string(),
    emphasis: z.array(z.string()),
    pauseAfterMs: z.number().min(0),
    exaggeration: z.number().min(0).max(1).optional(),
    cfgWeight: z.number().min(0).max(1).optional(),
  }),
  voiceId: z.string().min(1),
  quality: z.enum(['fast', 'balanced', 'high']).optional(),
  forceRegenerate: z.boolean().optional(),
  // Pocket TTS is the sole voice engine; legacy engine ids are rejected.
  engine: z.enum(['pocket']).optional(),
});

export async function POST(req: Request) {
  return handle(async () => {
    requireNodeRuntime('Director narration');
    const { dbUser } = await requireAuthedRequest(req);
    const body = await parseBody(segmentSchema, req);

    // Verify voice profile ownership and readiness
    const profile = await prisma.voiceProfile.findFirst({
      where: { id: body.voiceId, userId: dbUser.id, deletedAt: null },
    });
    if (!profile) throw new (await import('@/lib/errors')).ApiError(404, 'NOT_FOUND', 'Voice profile not found.');
    if (profile.status !== VOICE_STATUS.READY) {
      throw new (await import('@/lib/errors')).ApiError(409, 'VOICE_NOT_READY', 'Voice profile is not ready.');
    }
    // No need to check providerProfileId — generateDirectorSegment auto-registers
    // with the selected engine (Pocket TTS, the sole voice engine).

    const result = await generateDirectorSegment({
      userId: dbUser.id,
      segment: body.segment as DirectorSegment,
      voiceId: body.voiceId,
      // providerProfileId is optional — auto-registration handles it
      quality: body.quality,
      forceRegenerate: body.forceRegenerate,
      engine: body.engine,
    });

    // Build a signed URL if audio was generated
    let audioUrl: string | undefined;
    if (result.audioKey) {
      const { buildSignedUrl } = await import('@/lib/signed-url');
      audioUrl = buildSignedUrl('/api/storage', result.audioKey, dbUser.id, 15 * 60, {
        filename: `segment-${result.segmentId}.wav`,
      });
    }

    return json({ result: { ...result, audioUrl } });
  });
}
