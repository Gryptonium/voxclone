import { z } from 'zod';
import { handle, json, parseBody } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { internalJobsRequest, leaseSchema } from '@/lib/internal-jobs-api';
import { finishJob, getJob, reopenJob, touchNode } from '@/lib/job-queue';
import { resultForJob, settleJob } from '@/lib/job-settle';

export const runtime = 'nodejs';

// The outcome's shape depends on the job's kind; resultForJob checks it.
const completeSchema = leaseSchema.extend({ outcome: z.record(z.unknown()) });

/**
 * POST /api/internal/jobs/complete — the node finished a job. Settles it
 * exactly once per lease: a repeat for the same lease is a no-op 200, a
 * result from an attempt that no longer holds the lease is 409.
 */
export async function POST(req: Request) {
  return handle(async () => {
    const db = internalJobsRequest(req);
    const body = await parseBody(completeSchema, req);
    const now = Date.now();
    await touchNode(db, body.nodeId, now);

    const job = await getJob(db, body.jobId);
    if (!job) throw new ApiError(404, 'NOT_FOUND', 'Job not found.');
    const result = resultForJob(job.kind, job.payload, { ok: true, outcome: body.outcome });

    const status = result.ok ? 'succeeded' : 'failed';
    const finished = await finishJob(db, body, status, result.ok ? { result } : { error: result.message }, now);
    if (finished === 'duplicate') return json({ ok: true, duplicate: true });
    if (finished === 'stale') throw new ApiError(409, 'STALE_LEASE', 'This attempt no longer holds the job.');

    try {
      await settleJob(job.kind, job.payload, result);
    } catch (err) {
      await reopenJob(db, body, status, now);
      throw err;
    }
    return json({ ok: true, status });
  });
}
