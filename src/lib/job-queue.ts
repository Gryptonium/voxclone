import 'server-only';
import { d1Binding } from './runtime';
import { ensureD1Schema, type D1ExecLike } from './d1-schema';

// ===========================================================================
// M19b — THE HOSTED JOB QUEUE (D1)
//
// The lifecycle of a Job row, each transition a single statement so two
// requests can never both win it:
//
//   queued ──claim──▶ leased ──complete──▶ succeeded
//      ▲                │ └────fail──────▶ failed
//      └─retryable fail─┘
//
// A lease lasts LEASE_MS and is renewed by heartbeats. An expired lease is
// claimable again (attempts + 1) up to MAX_ATTEMPTS. A job is abandoned —
// failed by reapAbandonedJob — when its last attempt's lease expires, or when
// nothing has touched it for ABANDON_MS (no node online), so reserved credits
// are never stranded.
//
// complete/fail must name the lease they hold (jobId, attempt, nodeId): a
// late result from an expired attempt matches nothing and changes nothing.
// ===========================================================================

export const LEASE_MS = 90_000;
export const MAX_ATTEMPTS = 3;
export const ABANDON_MS = 15 * 60_000;

/** The queue's D1 database, or undefined off the hosted runtime. */
export function jobQueueDb(): D1ExecLike | undefined {
  return d1Binding();
}

export interface ClaimedJob {
  id: string;
  kind: string;
  payload: unknown;
  attempt: number;
  leaseExpiresAt: number;
}

export interface JobRow {
  id: string;
  kind: string;
  payload: unknown;
  status: string;
  attempts: number;
  leaseOwner: string | null;
  /** The settled result as stored (JSON text), when the job succeeded. */
  result: string | null;
}

interface RawJob {
  id: string;
  kind: string;
  payload: string;
  status?: string;
  attempts: number;
  leaseOwner?: string | null;
  leaseExpiresAt?: number | null;
  result?: string | null;
}

const CLAIM_SQL = `UPDATE "Job" SET "status" = 'leased', "leaseOwner" = ?1, "leaseExpiresAt" = ?2 + ?3,
  "attempts" = "attempts" + 1, "updatedAt" = ?2
WHERE "id" = (
  SELECT "id" FROM "Job"
  WHERE "kind" IN (SELECT "value" FROM json_each(?4))
    AND ("status" = 'queued' OR ("status" = 'leased' AND "leaseExpiresAt" < ?2))
    AND "attempts" < ?5
  ORDER BY "createdAt" LIMIT 1)
RETURNING "id", "kind", "payload", "attempts", "leaseExpiresAt"`;

const EXTEND_SQL = `UPDATE "Job" SET "leaseExpiresAt" = ?4 + ?5, "updatedAt" = ?4
WHERE "id" = ?1 AND "status" = 'leased' AND "attempts" = ?2 AND "leaseOwner" = ?3
RETURNING "leaseExpiresAt"`;

// leaseOwner and attempts stay on a finished row: a repeated complete/fail
// for the same lease is recognized as a duplicate, not a stale attempt.
const FINISH_SQL = `UPDATE "Job" SET "status" = ?4, "result" = ?5, "error" = ?6, "leaseExpiresAt" = NULL, "updatedAt" = ?7
WHERE "id" = ?1 AND "status" = 'leased' AND "attempts" = ?2 AND "leaseOwner" = ?3
RETURNING "id"`;

const REOPEN_SQL = `UPDATE "Job" SET "status" = 'leased', "result" = NULL, "error" = NULL, "updatedAt" = ?4,
  "leaseExpiresAt" = ?4 + ?5
WHERE "id" = ?1 AND "attempts" = ?2 AND "status" = ?3
RETURNING "id"`;

const REQUEUE_SQL = `UPDATE "Job" SET "status" = 'queued', "leaseOwner" = NULL, "leaseExpiresAt" = NULL, "error" = ?4, "updatedAt" = ?5
WHERE "id" = ?1 AND "status" = 'leased' AND "attempts" = ?2 AND "leaseOwner" = ?3 AND "attempts" < ?6
RETURNING "id"`;

const REAP_SQL = `UPDATE "Job" SET "status" = 'failed', "leaseExpiresAt" = NULL, "updatedAt" = ?1,
  "error" = CASE WHEN "status" = 'queued'
    THEN 'No generation node picked this job up in time.'
    ELSE 'The generation node stopped responding.' END
WHERE "id" = (
  SELECT "id" FROM "Job"
  WHERE ("status" = 'queued' AND "updatedAt" < ?1 - ?2)
     OR ("status" = 'leased' AND "leaseExpiresAt" < ?1 AND ("attempts" >= ?3 OR "leaseExpiresAt" < ?1 - ?2))
  ORDER BY "createdAt" LIMIT 1)
RETURNING "id", "kind", "payload", "attempts", "error"`;

const RECORD_NODE_SQL = `INSERT INTO "NodeHeartbeat" ("nodeId", "lastSeenAt", "engines", "version") VALUES (?1, ?2, ?3, ?4)
ON CONFLICT ("nodeId") DO UPDATE SET "lastSeenAt" = excluded."lastSeenAt", "engines" = excluded."engines", "version" = excluded."version"`;

const TOUCH_NODE_SQL = `INSERT INTO "NodeHeartbeat" ("nodeId", "lastSeenAt", "engines", "version") VALUES (?1, ?2, '[]', '')
ON CONFLICT ("nodeId") DO UPDATE SET "lastSeenAt" = excluded."lastSeenAt"`;

function parsePayload(raw: string): unknown {
  return JSON.parse(raw) as unknown;
}

/** Lease the oldest claimable job of one of `kinds`, or null when there is none. */
export async function claimJob(db: D1ExecLike, nodeId: string, kinds: string[], now: number): Promise<ClaimedJob | null> {
  await ensureD1Schema(db);
  const row = (await db
    .prepare(CLAIM_SQL)
    .bind(nodeId, now, LEASE_MS, JSON.stringify(kinds), MAX_ATTEMPTS)
    .first()) as RawJob | null;
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    payload: parsePayload(row.payload),
    attempt: Number(row.attempts),
    leaseExpiresAt: Number(row.leaseExpiresAt),
  };
}

/** Renew a held lease; null when the lease is no longer this node's. */
export async function extendLease(
  db: D1ExecLike,
  lease: { jobId: string; attempt: number; nodeId: string },
  now: number
): Promise<number | null> {
  await ensureD1Schema(db);
  const row = (await db
    .prepare(EXTEND_SQL)
    .bind(lease.jobId, lease.attempt, lease.nodeId, now, LEASE_MS)
    .first()) as { leaseExpiresAt: number } | null;
  return row ? Number(row.leaseExpiresAt) : null;
}

export async function getJob(db: D1ExecLike, jobId: string): Promise<JobRow | null> {
  await ensureD1Schema(db);
  const row = (await db
    .prepare(`SELECT "id", "kind", "payload", "status", "attempts", "leaseOwner", "result" FROM "Job" WHERE "id" = ?1`)
    .bind(jobId)
    .first()) as RawJob | null;
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    payload: parsePayload(row.payload),
    status: row.status ?? '',
    attempts: Number(row.attempts),
    leaseOwner: row.leaseOwner ?? null,
    result: row.result ?? null,
  };
}

export type FinishResult = 'finished' | 'duplicate' | 'stale';

/**
 * Move a held lease to a terminal status. 'duplicate' when this same lease
 * already finished with this status (a retried request); 'stale' when the
 * lease is not this node's current one — nothing changes either way.
 */
export async function finishJob(
  db: D1ExecLike,
  lease: { jobId: string; attempt: number; nodeId: string },
  status: 'succeeded' | 'failed',
  detail: { result?: unknown; error?: string },
  now: number
): Promise<FinishResult> {
  await ensureD1Schema(db);
  const row = await db
    .prepare(FINISH_SQL)
    .bind(
      lease.jobId,
      lease.attempt,
      lease.nodeId,
      status,
      detail.result === undefined ? null : JSON.stringify(detail.result),
      detail.error ?? null,
      now
    )
    .first();
  if (row) return 'finished';
  const current = await getJob(db, lease.jobId);
  const same =
    current?.status === status && current.attempts === lease.attempt && current.leaseOwner === lease.nodeId;
  return same ? 'duplicate' : 'stale';
}

/** Undo finishJob when settlement then failed, so the node's retry can settle. */
export async function reopenJob(
  db: D1ExecLike,
  lease: { jobId: string; attempt: number },
  status: 'succeeded' | 'failed',
  now: number
): Promise<void> {
  await db.prepare(REOPEN_SQL).bind(lease.jobId, lease.attempt, status, now, LEASE_MS).run();
}

/** Put a held lease back in the queue for another attempt; false when not allowed. */
export async function requeueJob(
  db: D1ExecLike,
  lease: { jobId: string; attempt: number; nodeId: string },
  error: string,
  now: number
): Promise<boolean> {
  await ensureD1Schema(db);
  const row = await db
    .prepare(REQUEUE_SQL)
    .bind(lease.jobId, lease.attempt, lease.nodeId, error, now, MAX_ATTEMPTS)
    .first();
  return row !== null;
}

/** Fail one abandoned job and return it, or null when none is abandoned. */
export async function reapAbandonedJob(
  db: D1ExecLike,
  now: number
): Promise<{ id: string; kind: string; payload: unknown; error: string } | null> {
  await ensureD1Schema(db);
  const row = (await db.prepare(REAP_SQL).bind(now, ABANDON_MS, MAX_ATTEMPTS).first()) as
    | (RawJob & { error: string })
    | null;
  if (!row) return null;
  return { id: row.id, kind: row.kind, payload: parsePayload(row.payload), error: row.error };
}

/** Full node report (claim): engines and version. */
export async function recordNode(
  db: D1ExecLike,
  node: { nodeId: string; engines: string[]; version: string },
  now: number
): Promise<void> {
  await ensureD1Schema(db);
  await db.prepare(RECORD_NODE_SQL).bind(node.nodeId, now, JSON.stringify(node.engines), node.version).run();
}

/** Last-seen only (heartbeat, complete, fail). */
export async function touchNode(db: D1ExecLike, nodeId: string, now: number): Promise<void> {
  await ensureD1Schema(db);
  await db.prepare(TOUCH_NODE_SQL).bind(nodeId, now).run();
}

// ------------------------------------------------------------------ status
/** A node that has not called in for this long is shown as offline. */
export const NODE_OFFLINE_MS = 90_000;

export interface NodeInfo {
  nodeId: string;
  lastSeenAt: number;
  online: boolean;
  engines: string[];
  version: string;
}

export interface QueueStatus {
  nodes: NodeInfo[];
  /** At least one node called in within NODE_OFFLINE_MS. */
  online: boolean;
  queued: number;
  running: number;
}

// One row each (the D1 slice used here has no multi-row read): the nodes
// come back as a JSON array.
const NODES_SQL = `SELECT json_group_array(json_object('nodeId', "nodeId", 'lastSeenAt', "lastSeenAt",
  'engines', "engines", 'version', "version")) AS "nodes"
FROM (SELECT * FROM "NodeHeartbeat" ORDER BY "lastSeenAt" DESC LIMIT 10)`;

const COUNTS_SQL = `SELECT
  COALESCE(SUM(CASE WHEN "status" = 'queued' THEN 1 ELSE 0 END), 0) AS "queued",
  COALESCE(SUM(CASE WHEN "status" = 'leased' THEN 1 ELSE 0 END), 0) AS "running"
FROM "Job"`;

/** Generation nodes and queue depth, for the hosted status surfaces. */
export async function queueStatus(db: D1ExecLike, now: number): Promise<QueueStatus> {
  await ensureD1Schema(db);
  const nodesRow = (await db.prepare(NODES_SQL).first()) as { nodes: string } | null;
  const raw = JSON.parse(nodesRow?.nodes ?? '[]') as Array<{
    nodeId: string;
    lastSeenAt: number;
    engines: string;
    version: string;
  }>;
  const nodes = raw.map((n) => ({
    nodeId: n.nodeId,
    lastSeenAt: Number(n.lastSeenAt),
    online: now - Number(n.lastSeenAt) <= NODE_OFFLINE_MS,
    engines: (JSON.parse(n.engines || '[]') as unknown[]).filter((e): e is string => typeof e === 'string'),
    version: n.version,
  }));
  const counts = (await db.prepare(COUNTS_SQL).first()) as { queued: number; running: number } | null;
  return {
    nodes,
    online: nodes.some((n) => n.online),
    queued: Number(counts?.queued ?? 0),
    running: Number(counts?.running ?? 0),
  };
}

/** A job's queue state by idempotency key, or null when there is no such job. */
export async function jobStatusByKey(db: D1ExecLike, idempotencyKey: string): Promise<string | null> {
  await ensureD1Schema(db);
  const row = (await db
    .prepare(`SELECT "status" FROM "Job" WHERE "idempotencyKey" = ?1`)
    .bind(idempotencyKey)
    .first()) as { status: string } | null;
  return row?.status ?? null;
}
