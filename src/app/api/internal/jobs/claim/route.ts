import { z } from 'zod';
import { handle, json, parseBody } from '@/lib/api';
import { internalJobsRequest, nodeIdSchema } from '@/lib/internal-jobs-api';
import { claimJob, finishJob, recordNode } from '@/lib/job-queue';
import { CLAIMABLE_KINDS, reapAbandonedJobs } from '@/lib/job-settle';
import { generationReadyToSynthesize } from '@/lib/services/generation';
import type { JobPayload } from '@/lib/jobs';

export const runtime = 'nodejs';

const claimSchema = z.object({
  nodeId: nodeIdSchema,
  engines: z.array(z.string().min(1).max(64)).max(16),
  version: z.string().max(40),
});

/**
 * POST /api/internal/jobs/claim — a generation node asks for work. Returns
 * the oldest claimable job under a fresh lease, or `{ job: null }`.
 */
export async function POST(req: Request) {
  return handle(async () => {
    const db = internalJobsRequest(req);
    const body = await parseBody(claimSchema, req);
    const now = Date.now();
    await recordNode(db, body, now);
    await reapAbandonedJobs(db, now);

    // A generation deleted (or swept) while queued is dropped here — its
    // reservation is released by generationReadyToSynthesize — and the next
    // job is offered instead.
    for (let i = 0; i < 5; i++) {
      const job = await claimJob(db, body.nodeId, CLAIMABLE_KINDS, now);
      if (!job) break;
      if (job.kind === 'generation') {
        const { generationId } = job.payload as JobPayload['generation'];
        if (!(await generationReadyToSynthesize(generationId))) {
          const lease = { jobId: job.id, attempt: job.attempt, nodeId: body.nodeId };
          await finishJob(db, lease, 'failed', { error: 'Generation was deleted before it ran.' }, now);
          continue;
        }
      }
      return json({ job });
    }
    return json({ job: null });
  });
}
