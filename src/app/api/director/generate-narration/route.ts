import { handle, json, parseBody, requireAuthedRequest } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { VOICE_STATUS } from '@/lib/constants';
import { enqueueJob } from '@/lib/jobs';
import {
  createNarrationJob,
  getNarrationJob,
  cancelNarrationJob,
  runNarrationJob,
} from '@/lib/director/generation';
import type { DeliveryPlan } from '@/lib/director/types';
import { requireNodeRuntime } from '@/lib/runtime';

export const runtime = 'nodejs';

// POST /api/director/generate-narration — start a full narration generation job
const startSchema = z.object({
  plan: z.object({
    id: z.string(),
    script: z.string(),
    deliveryInstructions: z.string(),
    overall: z.object({
      style: z.string(),
      pace: z.string(),
      energy: z.string(),
      expressiveness: z.string(),
      exaggeration: z.number().optional(),
      cfgWeight: z.number().optional(),
      speed: z.number().optional(),
    }),
    segments: z.array(z.object({
      id: z.number(),
      text: z.string(),
      purpose: z.string(),
      tone: z.string(),
      speed: z.number(),
      energy: z.string(),
      emphasis: z.array(z.string()),
      pauseAfterMs: z.number(),
      exaggeration: z.number().optional(),
      cfgWeight: z.number().optional(),
      status: z.string().optional(),
      audioUrl: z.string().optional(),
      audioDuration: z.number().optional(),
    })),
    estimatedDurationSeconds: z.number(),
    createdAt: z.string(),
  }),
  voiceId: z.string().min(1),
  quality: z.enum(['fast', 'balanced', 'high']).optional(),
  // Pocket TTS is the sole voice engine; legacy engine ids are rejected.
  engine: z.enum(['pocket']).optional(),
});

export async function POST(req: Request) {
  return handle(async () => {
    requireNodeRuntime('Director narration');
    const { dbUser } = await requireAuthedRequest(req);
    const body = await parseBody(startSchema, req);

    // Verify voice profile
    const profile = await prisma.voiceProfile.findFirst({
      where: { id: body.voiceId, userId: dbUser.id, deletedAt: null },
    });
    if (!profile) throw new (await import('@/lib/errors')).ApiError(404, 'NOT_FOUND', 'Voice profile not found.');
    if (profile.status !== VOICE_STATUS.READY) {
      throw new (await import('@/lib/errors')).ApiError(409, 'VOICE_NOT_READY', 'Voice profile is not ready.');
    }
    // No need to check providerProfileId — runNarrationJob auto-registers the
    // voice with the selected engine (Pocket TTS, the sole voice engine).

    const plan = body.plan as DeliveryPlan;

    // Create the narration job (engine locked at job creation)
    const job = createNarrationJob({
      userId: dbUser.id,
      plan,
      voiceId: body.voiceId,
      quality: body.quality,
      engine: body.engine,
    });

    // Fire-and-forget: run in background via the existing job queue
    // providerProfileId is undefined — runNarrationJob auto-registers with the engine
    void enqueueJob(() =>
      runNarrationJob(job.id, plan, undefined, body.quality)
    );

    return json({ jobId: job.id, totalSegments: plan.segments.length }, 202);
  });
}

// GET /api/director/generate-narration?jobId=xxx — poll narration job status
export async function GET(req: Request) {
  return handle(async () => {
    requireNodeRuntime('Director narration');
    const { dbUser } = await requireUser();
    const url = new URL(req.url);
    const jobId = url.searchParams.get('jobId');

    if (!jobId) {
      throw new (await import('@/lib/errors')).ApiError(400, 'MISSING_PARAM', 'jobId is required.');
    }

    const job = getNarrationJob(jobId);
    if (!job || job.userId !== dbUser.id) {
      throw new (await import('@/lib/errors')).ApiError(404, 'NOT_FOUND', 'Narration job not found.');
    }

    // Build signed URLs for any completed segments
    const { buildSignedUrl } = await import('@/lib/signed-url');
    const segmentResults = job.segmentResults.map((r) => ({
      ...r,
      audioUrl: r.audioKey
        ? buildSignedUrl('/api/storage', r.audioKey, dbUser.id, 15 * 60, {
            filename: `segment-${r.segmentId}.wav`,
          })
        : undefined,
    }));

    return json({
      jobId: job.id,
      status: job.status,
      planId: job.planId,
      currentSegment: job.currentSegment,
      totalSegments: job.totalSegments,
      segmentResults,
      assembledAudioUrl: job.assembledAudioUrl,
      totalDurationSeconds: job.totalDurationSeconds,
      totalGenerationTimeMs: job.totalGenerationTimeMs,
      error: job.error,
    });
  });
}

// DELETE /api/director/generate-narration?jobId=xxx — cancel a narration job
export async function DELETE(req: Request) {
  return handle(async () => {
    requireNodeRuntime('Director narration');
    const { dbUser } = await requireAuthedRequest(req);
    const url = new URL(req.url);
    const jobId = url.searchParams.get('jobId');

    if (!jobId) {
      throw new (await import('@/lib/errors')).ApiError(400, 'MISSING_PARAM', 'jobId is required.');
    }

    const job = getNarrationJob(jobId);
    if (!job || job.userId !== dbUser.id) {
      throw new (await import('@/lib/errors')).ApiError(404, 'NOT_FOUND', 'Narration job not found.');
    }

    const cancelled = cancelNarrationJob(jobId);
    return json({ cancelled });
  });
}
