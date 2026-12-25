import 'server-only';
import { jobQueueDb, jobStatusByKey, queueStatus, type QueueStatus } from './job-queue';

// M19b — what the hosted site tells users about its generation node. Off the
// hosted runtime there is no queue and every answer is null, so callers keep
// their existing behavior.

/** Generation nodes and queue depth, or null when not hosted. */
export async function generationNodeStatus(now = Date.now()): Promise<QueueStatus | null> {
  const db = jobQueueDb();
  return db ? queueStatus(db, now) : null;
}

export interface GenerationQueueInfo {
  /** queued: no node has picked it up yet; running: a node is synthesizing it. */
  state: 'queued' | 'running';
  /** Whether any generation node is online right now. */
  nodeOnline: boolean;
}

/**
 * Where processing generations stand in the hosted queue, by id. Empty when
 * not hosted; generations whose job has finished are left out.
 */
export async function generationQueueInfo(
  generationIds: string[],
  now = Date.now()
): Promise<Record<string, GenerationQueueInfo>> {
  const db = jobQueueDb();
  if (!db || generationIds.length === 0) return {};
  const { online } = await queueStatus(db, now);
  const info: Record<string, GenerationQueueInfo> = {};
  for (const id of generationIds.slice(0, 50)) {
    const status = await jobStatusByKey(db, `generation:${id}`);
    if (status === 'queued') info[id] = { state: 'queued', nodeOnline: online };
    else if (status === 'leased') info[id] = { state: 'running', nodeOnline: online };
  }
  return info;
}
