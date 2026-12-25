import { z } from 'zod';
import { handle, json, parseBody } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { internalJobsRequest, leaseSchema } from '@/lib/internal-jobs-api';
import { finishJob, getJob, reopenJob, requeueJob, touchNode } from '@/lib/job-queue';
import { failureSchema, resultForJob, settleJob } from '@/lib/job-settle';

export const runtime = 'nodejs';

const failSchema = leaseSchema.extend({
  failure: failureSchema,
  /** The node hit a transient problem: give the job another attempt if any remain. */
  retryable: z.boolean().default(false),
});

/**
 * POST /api/internal/jobs/fail — the node could not finish a job. Retryable
 * failures go back to the queue while attempts remain; otherwise the job
 * fails and its generation is settled as failed (reservation released).
 */
export async function POST(req: Request) {
  return handle(async () => {
    const db = internalJobsRequest(req);
    const body = await parseBody(failSchema, req);
    const now = Date.now();
    await touchNode(db, body.nodeId, now);

    const job = await getJob(db, body.jobId);
    if (!job) throw new ApiError(404, 'NOT_FOUND', 'Job not found.');
    const result = resultForJob(job.kind, job.payload, { ok: false, failure: body.failure });

    if (body.retryable && (await requeueJob(db, body, body.failure.message, now))) {
      return json({ ok: true, status: 'queued' });
    }

    const finished = await finishJob(db, body, 'failed', { error: body.failure.message }, now);
    if (finished === 'duplicate') return json({ ok: true, duplicate: true });
    if (finished === 'stale') throw new ApiError(409, 'STALE_LEASE', 'This attempt no longer holds the job.');

    try {
      await settleJob(job.kind, job.payload, result);
    } catch (err) {
      await reopenJob(db, body, 'failed', now);
      throw err;
    }
    return json({ ok: true, status: 'failed' });
  });
}
