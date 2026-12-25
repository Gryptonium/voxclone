import { z } from 'zod';
import { handle, json, parseBody, requireAuthedRequest } from '@/lib/api';
import { prisma } from '@/lib/db';
import { getStorage } from '@/lib/storage';
import { buildSignedUrl } from '@/lib/signed-url';
import { log, ApiError } from '@/lib/errors';
import {
  masterNarration,
  getPresetConfig,
  type MasteringPreset,
  type EqProfile,
  type DeEssingLevel,
  type DynamicsPreset,
} from '@/lib/director/narration-mastering';
import { assertFeature, reserveOrThrow, settleUsage } from '@/lib/enforcement';
import { userIsAdmin } from '@/lib/auth';
import { requireNodeRuntime } from '@/lib/runtime';

export const runtime = 'nodejs';

const masterSchema = z.object({
  /** Director narration job ID (to find the raw audio). */
  jobId: z.string().min(1),
  /** Mastering preset. */
  preset: z.enum(['udemy', 'youtube', 'podcast', 'clean-wav', 'custom']).default('udemy'),
  /** EQ profile override. */
  eq: z.enum(['natural', 'warm', 'clear', 'broadcast']).optional(),
  /** Dynamics preset override. */
  dynamics: z.enum(['natural', 'course', 'broadcast']).optional(),
  /** De-essing level override. */
  deEssing: z.enum(['off', 'light', 'medium']).optional(),
  /** Pause cleanup toggle. */
  pauseCleanup: z.boolean().optional(),
  /** Custom loudness target (LUFS). */
  customLoudness: z.number().min(-30).max(0).optional(),
  /** Custom true peak limit (dBTP). */
  customTruePeak: z.number().min(-10).max(0).optional(),
  /** Output format. */
  outputFormat: z.enum(['wav', 'mp3']).default('wav'),
  /** MP3 bitrate. */
  mp3Bitrate: z.string().optional(),
});

/**
 * POST /api/director/master — Apply mastering to a Director narration.
 *
 * The raw narration is preserved. A new mastered version is created.
 */
export async function POST(req: Request) {
  return handle(async () => {
    requireNodeRuntime('Narration mastering');
    const { dbUser } = await requireAuthedRequest(req);
    const body = await parseBody(masterSchema, req);

    // Find the narration job
    const job = await (await import('@/lib/director/generation')).getNarrationJob(body.jobId);
    if (!job || job.userId !== dbUser.id) {
      throw new ApiError(404, 'NOT_FOUND', 'Narration job not found.');
    }
    if (!job.assembledAudioKey) {
      throw new ApiError(400, 'NOT_READY', 'Narration has not been assembled yet.');
    }

    // --- M19: mastering entitlement + accounting (Section T) ---
    // Advanced mastering requires PRO; standard mastering requires CREATOR.
    // The dev policy prices mastering at zero — the reservation still exists
    // as an auditable ledger row so future pricing changes are a policy edit,
    // not a code change.
    let ledgerId: string | null = null;
    if (!(await userIsAdmin(dbUser.id))) {
      await assertFeature(dbUser.id, body.preset === 'custom' ? 'masteringAdvanced' : 'masteringStandard');
      const reservation = await reserveOrThrow({
        userId: dbUser.id,
        operation: 'mastering',
        estimatedCredits: 0,
        jobId: body.jobId,
        metadata: { preset: body.preset, outputFormat: body.outputFormat },
      });
      ledgerId = reservation.ledgerId;
    }

    // Read the raw audio
    const rawObject = await getStorage().get(job.assembledAudioKey);
    if (!rawObject) {
      throw new ApiError(500, 'STORAGE_ERROR', 'Could not read the raw narration audio.');
    }

    // Build mastering config
    const config = getPresetConfig(body.preset, {
      eq: body.eq,
      dynamics: body.dynamics,
      deEssing: body.deEssing,
      pauseCleanup: body.pauseCleanup,
      customLoudness: body.customLoudness,
      customTruePeak: body.customTruePeak,
      outputFormat: body.outputFormat,
      mp3Bitrate: body.mp3Bitrate,
    });

    // Apply mastering
    log('info', 'director mastering: starting', {
      jobId: body.jobId,
      preset: body.preset,
      format: body.outputFormat,
    });

    const { buffer: masteredBuffer, report, processingTimeMs } = await masterNarration(
      rawObject.body,
      dbUser.id,
      body.jobId,
      config,
    );

    // M19: settle the mastering ledger row (zero-cost in the dev policy —
    // settled at its recorded multiplier for a complete audit trail).
    if (ledgerId) {
      await settleUsage({
        ledgerId,
        userId: dbUser.id,
        operation: 'mastering',
        durationSeconds: 0,
        metadata: { processingTimeMs, preset: body.preset },
      }).catch(() => undefined);
    }

    // Store the mastered audio
    const ext = body.outputFormat === 'mp3' ? 'mp3' : 'wav';
    const masteredKey = `users/${dbUser.id}/director-mastered/${body.jobId}-${body.preset}.${ext}`;
    const mime = body.outputFormat === 'mp3' ? 'audio/mpeg' : 'audio/wav';
    await getStorage().put(masteredKey, masteredBuffer, mime, {
      'x-ai-generated': 'true',
      'x-mastered': 'true',
      'x-preset': body.preset,
    });

    // Build signed URLs
    const masteredUrl = buildSignedUrl('/api/storage', masteredKey, dbUser.id, 15 * 60, {
      filename: `narration-${body.preset}-master.${ext}`,
    });

    const rawUrl = buildSignedUrl('/api/storage', job.assembledAudioKey, dbUser.id, 15 * 60, {
      filename: 'narration-raw.wav',
    });

    return json({
      masteredKey,
      masteredUrl,
      rawKey: job.assembledAudioKey,
      rawUrl,
      report,
      processingTimeMs,
    });
  });
}
