import 'server-only';
import { log } from './errors';
import { d1Binding } from './runtime';
import { ensureD1Schema, type D1ExecLike } from './d1-schema';
import type { GenerateInput } from './services/generation';
import type { ReferenceSample } from './services/voice';

/**
 * Minimal in-process FIFO job queue.
 *
 * Slow synthesis (a local TTS engine on CPU can take minutes per
 * sentence) runs in the background so the generation API returns immediately.
 * Jobs run strictly one at a time: concurrent submissions are serialized,
 * which keeps a single-CPU box from thrashing and provider calls in order.
 *
 * Single-instance only — in-flight jobs live in this process's memory. If the
 * server restarts mid-job, the generation row stays `processing` until the
 * next submit or poll sweeps stale rows (see sweepStaleGenerations in
 * src/lib/services/generation.ts).
 */
let tail: Promise<unknown> = Promise.resolve();

/** Run `run` after every previously enqueued job has settled (serial queue). */
export function enqueueJob<T>(run: () => Promise<T>): Promise<T> {
  const job = tail.then(run);
  // Keep the chain alive even when this job rejects; failures are reported to
  // the caller's own catch handler, never break the queue.
  tail = job.then(
    () => undefined,
    (err) => {
      log('error', 'background job failed', {
        message: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
      });
    }
  );
  return job;
}

// ---------------------------------------------------------------------------
// M19b — one entry point for background work, on either runtime.
//
//  * Node (dev server, tests, the packaged exe): the in-process queue above,
//    unchanged — `opts.local` runs here.
//  * Hosted (Workers): no process lives long enough to run the work, so a
//    Job row is queued in D1 for a generation node to claim through the
//    internal jobs API. `opts.local` is not called.
//
// Payloads carry everything the node needs: it never reads the database.
// ---------------------------------------------------------------------------

export interface JobPayload {
  generation: {
    /** Echoed back on complete/fail; the Worker settles this row. */
    generationId: string;
    /** Namespaces the output's storage key. */
    userId: string;
    engine: string;
    /** The engine's id for this voice, or null to register it first. */
    providerProfileId: string | null;
    /** Set when providerProfileId is null: what to register with the engine. */
    registration: {
      voiceProfileId: string;
      name: string;
      speakerName: string;
      /** Null when the voice has no ready sample (the job then fails). */
      sample: ReferenceSample | null;
    } | null;
    /** Pronunciation-resolved, preprocessed text — exactly what is synthesized. */
    synthesisText: string;
    input: GenerateInput;
    includeDisclosure: boolean;
    /**
     * Hosted: fail rather than deliver audio whose requested disclosure chime
     * the provider did not confirm. Locally the row records what was applied.
     */
    requireDisclosure: boolean;
  };
  sample_validation: {
    sampleId: string;
    userId: string;
    voiceProfileId: string;
    /** The raw upload, under users/{uid}/voices/{vid}/samples/pending/. */
    pendingKey: string;
    mimeType: string;
    /** The uploaded file name (format detection uses its extension). */
    filename: string;
    /** The hosted site's limits, so the node judges by the site's rules. */
    minSeconds: number;
    maxSeconds: number;
  };
}

export type JobKind = keyof JobPayload;

// A repeated dispatch (retried request, double submit) hits the unique
// idempotencyKey and inserts nothing.
const INSERT_JOB_SQL = `INSERT INTO "Job" ("id", "kind", "payload", "status", "attempts", "idempotencyKey", "createdAt", "updatedAt")
VALUES (?1, ?2, ?3, 'queued', 0, ?4, ?5, ?5)
ON CONFLICT ("idempotencyKey") DO NOTHING`;

export async function dispatchJob<K extends JobKind>(
  kind: K,
  payload: JobPayload[K],
  opts: { idempotencyKey: string; local: () => Promise<unknown> }
): Promise<void> {
  const db = d1Binding();
  if (!db) {
    // Fire-and-forget, as before: the queue logs failures itself.
    enqueueJob(opts.local).catch(() => undefined);
    return;
  }
  await insertJob(db, kind, payload, opts.idempotencyKey);
}

/** Queue a Job row in D1; a repeated idempotency key is a no-op. */
export async function insertJob<K extends JobKind>(
  db: D1ExecLike,
  kind: K,
  payload: JobPayload[K],
  idempotencyKey: string
): Promise<void> {
  await ensureD1Schema(db);
  await db
    .prepare(INSERT_JOB_SQL)
    .bind(crypto.randomUUID(), kind, JSON.stringify(payload), idempotencyKey, Date.now())
    .run();
}
