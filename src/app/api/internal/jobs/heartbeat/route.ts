import { handle, json, parseBody } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { internalJobsRequest, leaseSchema } from '@/lib/internal-jobs-api';
import { extendLease, touchNode } from '@/lib/job-queue';

export const runtime = 'nodejs';

/**
 * POST /api/internal/jobs/heartbeat — renew the lease on a running job.
 * 409 LEASE_LOST tells the node to stop: the job is no longer its own.
 */
export async function POST(req: Request) {
  return handle(async () => {
    const db = internalJobsRequest(req);
    const lease = await parseBody(leaseSchema, req);
    const now = Date.now();
    await touchNode(db, lease.nodeId, now);
    const leaseExpiresAt = await extendLease(db, lease, now);
    if (leaseExpiresAt === null) throw new ApiError(409, 'LEASE_LOST', 'This job is no longer leased to this node.');
    return json({ leaseExpiresAt });
  });
}
