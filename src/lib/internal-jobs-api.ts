import 'server-only';
import { z } from 'zod';
import { ApiError } from './errors';
import { requireNodeToken } from './node-auth';
import { jobQueueDb } from './job-queue';
import type { D1ExecLike } from './d1-schema';

// Shared front door of the four /api/internal/jobs/* routes: the node token
// first (a bare 401), then the hosted queue — off the hosted runtime there
// is no queue and the routes answer 404 as if they did not exist.

export const nodeIdSchema = z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/, 'Invalid node id.');

export const leaseSchema = z.object({
  nodeId: nodeIdSchema,
  jobId: z.string().min(1).max(64),
  attempt: z.number().int().positive(),
});

export function internalJobsRequest(req: Request): D1ExecLike {
  requireNodeToken(req);
  const db = jobQueueDb();
  if (!db) throw new ApiError(404, 'NOT_FOUND', 'Not found.');
  return db;
}
