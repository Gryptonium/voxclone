import 'server-only';
import { z } from 'zod';
import { ApiError, log } from './errors';
import { assertSafeKey } from './storage';
import { reapAbandonedJob, jobQueueDb, type JobRow } from './job-queue';
import { settleGenerationJob } from './services/generation';
import { settleSampleValidation } from './services/voice';
import type { JobKind, JobPayload } from './jobs';
import type { GenerationOutcome, GenerationFailure } from './services/generation-job';
import type { SampleVerdict } from './services/sample-validation';

// ===========================================================================
// M19b — SETTLING HOSTED JOBS
//
// What a generation node reports is checked against the job it belongs to
// before anything is written: the node is trusted to synthesize and to judge
// audio, not to choose whose files a row points at, which engine a voice id
// is saved under, or whether the disclosure rule applies.
// ===========================================================================

/** Job kinds the internal API hands out. */
export const CLAIMABLE_KINDS: JobKind[] = ['generation', 'sample_validation'];

/** A job that could not produce a result (node error, abandoned, …). */
export type JobFailure = GenerationFailure;

export type JobResult = GenerationOutcome | SampleVerdict | JobFailure;

const registrationSchema = z
  .object({ engine: z.string().min(1).max(64), providerProfileId: z.string().min(1).max(200) })
  .nullable();

const generationOutcomeSchema = z.object({
  storageKey: z.string().min(1).max(300),
  format: z.enum(['wav', 'mp3', 'm4a', 'webm']),
  sizeBytes: z.number().int().nonnegative(),
  durationSeconds: z.number().nonnegative().max(24 * 60 * 60),
  synthesisSeconds: z.number().nonnegative(),
  disclosureApplied: z.boolean(),
  registration: registrationSchema,
});

const sampleVerdictSchema = z.discriminatedUnion('verdict', [
  z.object({
    verdict: z.literal('ready'),
    format: z.enum(['wav', 'mp3', 'm4a', 'webm']),
    durationSeconds: z.number().positive().max(24 * 60 * 60),
    sampleRate: z.number().int().positive().nullable(),
    channels: z.number().int().positive().nullable(),
    normalizedStorageKey: z.string().min(1).max(300).nullable(),
    normalizedSizeBytes: z.number().int().nonnegative(),
    warnings: z.array(z.string().max(300)).max(20),
    meanVolumeDb: z.number().nullable(),
    maxVolumeDb: z.number().nullable(),
  }),
  z.object({ verdict: z.literal('rejected'), reason: z.string().min(1).max(300) }),
]);

export const failureSchema = z.object({
  code: z.enum(['VOICE_REGISTRATION_FAILED', 'SYNTHESIS_FAILED', 'DISCLOSURE_UNAVAILABLE', 'NODE_UNAVAILABLE']),
  message: z.string().min(1).max(300),
  registration: registrationSchema,
});

function invalid(message: string): ApiError {
  return new ApiError(400, 'INVALID_RESULT', message);
}

function assertKeyUnder(key: string, prefix: string): void {
  if (!key.startsWith(prefix)) throw invalid('Storage key is outside this job’s namespace.');
  try {
    assertSafeKey(key);
  } catch {
    throw invalid('Storage key is not a valid storage key.');
  }
}

/** Largest file a node may store through the site (Workers cap request bodies). */
export const MAX_JOB_FILE_BYTES = 95 * 1024 * 1024;

/** The one input file a job may read, and the folder its output belongs in. */
function jobFileScope(job: JobRow): { input: string | null; outputPrefix: string } {
  if (job.kind === 'generation') {
    const p = job.payload as JobPayload['generation'];
    return { input: p.registration?.sample?.storageKey ?? null, outputPrefix: `users/${p.userId}/generations/` };
  }
  if (job.kind === 'sample_validation') {
    const p = job.payload as JobPayload['sample_validation'];
    return { input: p.pendingKey, outputPrefix: `users/${p.userId}/voices/${p.voiceProfileId}/samples/` };
  }
  throw new ApiError(403, 'FORBIDDEN', 'This job has no files.');
}

/**
 * The node token alone opens no files: a read or write needs the current
 * lease on the job, and stays inside that job's input and output folder.
 * Discard needs no lease — a node that lost one removes its unused output —
 * but never touches a file the job's result points at.
 */
export function assertFileAccess(
  job: JobRow,
  lease: { attempt: number; nodeId: string },
  key: string,
  mode: 'read' | 'write' | 'discard'
): void {
  const { input, outputPrefix } = jobFileScope(job);
  const isOutput = key.startsWith(outputPrefix) && !key.includes('/pending/');
  const allowed = mode === 'read' ? key === input : isOutput;
  if (!allowed) throw new ApiError(403, 'FORBIDDEN', 'This file is outside the job.');
  try {
    assertSafeKey(key);
  } catch {
    throw new ApiError(403, 'FORBIDDEN', 'This file is outside the job.');
  }
  if (mode === 'discard') {
    if (job.result?.includes(key)) throw new ApiError(409, 'FILE_IN_USE', 'This file belongs to the job’s result.');
    return;
  }
  if (job.status !== 'leased' || job.attempts !== lease.attempt || job.leaseOwner !== lease.nodeId) {
    throw new ApiError(409, 'STALE_LEASE', 'This attempt no longer holds the job.');
  }
}

/**
 * Check a node's report against the job's own payload and turn it into what
 * the settle step records. Throws 400 before any side effect.
 */
export function resultForJob(
  kind: string,
  payload: unknown,
  report: { ok: true; outcome: unknown } | { ok: false; failure: z.infer<typeof failureSchema> }
): JobResult {
  if (kind === 'sample_validation') {
    if (!report.ok) return { ok: false, ...report.failure, registration: null };
    const parsed = sampleVerdictSchema.safeParse(report.outcome);
    if (!parsed.success) throw invalid('Malformed sample verdict.');
    const verdict = parsed.data;
    if (verdict.verdict === 'ready' && verdict.normalizedStorageKey) {
      const p = payload as JobPayload['sample_validation'];
      const key = verdict.normalizedStorageKey;
      assertKeyUnder(key, `users/${p.userId}/voices/${p.voiceProfileId}/samples/`);
      if (key.includes('/pending/')) throw invalid('Normalized audio must not be stored as pending.');
    }
    return { ok: true, ...verdict };
  }

  if (kind !== 'generation') throw invalid(`Unsupported job kind: ${kind}.`);
  const p = payload as JobPayload['generation'];
  const registration = report.ok ? null : report.failure.registration;
  if (!report.ok) {
    if (registration && registration.engine !== p.engine) throw invalid('Registration engine does not match the job.');
    return { ok: false, ...report.failure };
  }

  const parsed = generationOutcomeSchema.safeParse(report.outcome);
  if (!parsed.success) throw invalid('Malformed generation outcome.');
  const outcome = parsed.data;
  if (outcome.registration && outcome.registration.engine !== p.engine) {
    throw invalid('Registration engine does not match the job.');
  }
  assertKeyUnder(outcome.storageKey, `users/${p.userId}/generations/`);
  // Defense in depth: the node already refuses this, but the rule is the
  // Worker's to keep.
  if (p.requireDisclosure && p.includeDisclosure && !outcome.disclosureApplied) {
    return {
      ok: false,
      code: 'DISCLOSURE_UNAVAILABLE',
      message: 'The audible AI disclosure could not be added to this audio, so it was not delivered. Try again.',
      registration: outcome.registration,
    };
  }
  return { ok: true, ...outcome };
}

/** Record a job's settled result on the rows it belongs to. */
export async function settleJob(kind: string, payload: unknown, result: JobResult): Promise<void> {
  if (kind === 'generation') {
    await settleGenerationJob(
      (payload as JobPayload['generation']).generationId,
      result as GenerationOutcome | GenerationFailure
    );
    return;
  }
  if (kind === 'sample_validation') {
    await settleSampleValidation(payload as JobPayload['sample_validation'], result as SampleVerdict | JobFailure);
    return;
  }
  throw new Error(`No settle step for job kind ${kind}.`);
}

/**
 * Fail and settle every abandoned job (no node finished it in time), so the
 * reservation is released and the row shows why. Bounded per call; the next
 * call continues.
 */
export async function reapAbandonedJobs(db = jobQueueDb(), now = Date.now()): Promise<number> {
  if (!db) return 0;
  let reaped = 0;
  for (; reaped < 25; reaped++) {
    const job = await reapAbandonedJob(db, now);
    if (!job) break;
    log('warn', 'job abandoned', { id: job.id, kind: job.kind });
    await settleJob(job.kind, job.payload, {
      ok: false,
      code: 'NODE_UNAVAILABLE',
      message: `${job.error} Try again.`,
      registration: null,
    }).catch((err) => {
      log('error', 'abandoned job settle failed', {
        id: job.id,
        message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
      });
    });
  }
  return reaped;
}
