import { z } from 'zod';
import { handle, json, parseBody, requireAuthedRequest } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { analyzeScript } from '@/lib/director/analyzer';
import { getPresetById } from '@/lib/director/presets';
import {
  createEnhanceJob,
  getEnhanceJob,
  cancelEnhanceJob,
  getCurrentEnhanceJob,
} from '@/lib/director/enhance-jobs';
import type { DirectorProfile } from '@/lib/director/types';
import { requireNodeRuntime } from '@/lib/runtime';

export const runtime = 'nodejs';

const createSchema = z.object({
  script: z.string().min(10).max(10000),
  deliveryInstructions: z.string().max(2000).default(''),
  presetId: z.string().optional(),
  profile: z.enum(['fast', 'balanced', 'deep']).default('balanced'),
  modelOverride: z.string().optional(),
  /** The deterministic plan to enhance (sent back for reference). */
  localPlan: z.record(z.any()),
});

/**
 * POST /api/director/enhance — Start background AI enhancement.
 *
 * Returns { jobId, status: 'queued' } or 409 if a job is already running.
 */
export async function POST(req: Request) {
  return handle(async () => {
    requireNodeRuntime('AI script enhancement');
    await requireAuthedRequest(req);
    const body = await parseBody(createSchema, req);

    const job = createEnhanceJob({
      script: body.script,
      deliveryInstructions: body.deliveryInstructions,
      presetId: body.presetId,
      profile: body.profile as DirectorProfile,
      localPlan: body.localPlan as any,
      modelOverride: body.modelOverride,
    });

    if (!job) {
      // A job is already running
      const current = getCurrentEnhanceJob();
      throw new ApiError(409, 'ENHANCE_BUSY', `AI enhancement is already in progress (job ${current?.id ?? 'unknown'}). Cancel it first or wait.`);
    }

    return json({
      jobId: job.id,
      status: job.status,
      profile: body.profile,
    });
  });
}

/**
 * GET /api/director/enhance?jobId=... — Poll enhancement job status.
 *
 * Returns job details including status, aiPlan when complete, error when failed.
 */
export async function GET(req: Request) {
  return handle(async () => {
    requireNodeRuntime('AI script enhancement');
    await requireAuthedRequest(req);
    const url = new URL(req.url);
    const jobId = url.searchParams.get('jobId');

    if (!jobId) {
      // Return current job status
      const current = getCurrentEnhanceJob();
      return json({
        currentJob: current ? {
          id: current.id,
          status: current.status,
          profile: current.profile,
          model: current.model,
          elapsedMs: current.startedAt ? Date.now() - current.startedAt : 0,
          createdAt: current.createdAt,
        } : null,
      });
    }

    const job = getEnhanceJob(jobId);
    if (!job) {
      throw new ApiError(404, 'JOB_NOT_FOUND', `Enhancement job ${jobId} not found.`);
    }

    return json({
      id: job.id,
      status: job.status,
      profile: job.profile,
      model: job.model,
      aiPlan: job.status === 'complete' ? job.aiPlan : null,
      error: job.error,
      elapsedMs: job.startedAt ? Date.now() - job.startedAt : 0,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
    });
  });
}

/**
 * DELETE /api/director/enhance?jobId=... — Cancel an enhancement job.
 */
export async function DELETE(req: Request) {
  return handle(async () => {
    requireNodeRuntime('AI script enhancement');
    await requireAuthedRequest(req);
    const url = new URL(req.url);
    const jobId = url.searchParams.get('jobId');

    if (!jobId) {
      throw new ApiError(400, 'MISSING_JOB_ID', 'Provide jobId to cancel.');
    }

    const cancelled = cancelEnhanceJob(jobId);
    return json({ cancelled, jobId });
  });
}
