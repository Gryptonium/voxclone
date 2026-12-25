import 'server-only';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { prisma } from '../db';
import { getStorage } from '../storage';
import { getProviderForEngine } from '../providers';
import { log, ApiError } from '../errors';
import { AUDIO_MIME, AUDIO_EXT } from '../constants';
import { preprocessForSynthesis } from '../text-preprocess';
import { applyPronunciationOverrides } from '../pronunciation';
import { buildSynthesisDictionary } from '../pronunciation-lookup';
import { ffmpegPath, parseWavInfo } from '../audio';
import { execFile } from 'node:child_process';
import { writeFile, readFile, rm, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { DeliveryPlan, DirectorSegment } from './types';
import type { GenerateSpeechInput } from '../providers/types';
import { ensureVoiceForEngine } from '../services/voice';
import { mapDeliveryToProvider } from '../providers/capabilities';
import {
  assertEngine,
  reserveOrThrow,
  settleUsage,
  releaseUsage,
} from '../enforcement';
import { userIsAdmin } from '../auth';

// ---------------------------------------------------------------------------
// Auto-registration: ensure a voice profile is registered with the voice engine
// ---------------------------------------------------------------------------

/**
 * Ensure a voice profile is registered with the requested engine for Director
 * generation. Pocket TTS is the sole voice engine (v1.2.0); this is a thin
 * wrapper over the shared per-engine ensure (providerData based). Historical
 * profiles created on other engines keep their legacy ids untouched — a new
 * registration writes only the per-engine providerData entry.
 */
export async function ensureVoiceProfileForDirector(
  userId: string,
  voiceId: string,
  engine: string,
): Promise<string> {
  return ensureVoiceForEngine(userId, voiceId, engine);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SegmentGenerationResult {
  segmentId: number;
  status: 'complete' | 'error';
  audioUrl?: string;
  audioKey?: string;
  durationSeconds?: number;
  error?: string;
  generationTimeMs: number;
}

export interface NarrationGenerationResult {
  planId: string;
  status: 'complete' | 'partial' | 'error';
  segments: SegmentGenerationResult[];
  assembledAudioUrl?: string;
  assembledAudioKey?: string;
  totalDurationSeconds: number;
  totalGenerationTimeMs: number;
}

export type NarrationJobStatus =
  | 'pending'
  | 'generating'
  | 'assembling'
  | 'complete'
  | 'partial'
  | 'error'
  | 'cancelled';

export interface NarrationJob {
  id: string;
  userId: string;
  status: NarrationJobStatus;
  planId: string;
  voiceId: string;
  /** TTS engine selected for this job (locked at creation). */
  engine: string;
  currentSegment: number;
  totalSegments: number;
  segmentResults: SegmentGenerationResult[];
  assembledAudioKey?: string;
  assembledAudioUrl?: string;
  totalDurationSeconds: number;
  totalGenerationTimeMs: number;
  error?: string;
  createdAt: string;
}

// In-memory job store (single-instance, same as existing jobs.ts pattern)
const narrationJobs = new Map<string, NarrationJob>();

// ---------------------------------------------------------------------------
// Segment fingerprinting for caching
// ---------------------------------------------------------------------------

export function segmentFingerprint(
  segment: DirectorSegment,
  voiceId: string,
  engine: string = 'pocket',
): string {
  const data = JSON.stringify({
    engine,
    text: segment.text,
    voiceId,
    speed: segment.speed,
    exaggeration: segment.exaggeration,
    cfgWeight: segment.cfgWeight,
  });
  return createHash('sha256').update(data).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// Map Director segment to the provider's GenerateSpeechInput
// ---------------------------------------------------------------------------

function buildSegmentInput(
  segment: DirectorSegment,
  voiceId: string,
  providerProfileId: string,
  options?: {
    quality?: 'fast' | 'balanced' | 'high';
    engine?: string;
    speed?: number;
    exaggeration?: number;
    cfgWeight?: number;
  },
): GenerateSpeechInput {
  // Capability mapping: only pass controls the selected engine can honor.
  // Unsupported Director intentions are dropped here (never a failure).
  const engine = options?.engine ?? 'pocket';
  const mapped = mapDeliveryToProvider(
    {
      speed: options?.speed ?? segment.speed,
      exaggeration: segment.exaggeration,
      cfgWeight: segment.cfgWeight,
    },
    engine,
  );
  if (mapped.ignored.length > 0) {
    log('info', 'director: engine cannot honor some delivery controls (safely ignored)', {
      engine,
      ignored: mapped.ignored,
      segmentId: segment.id,
    });
  }
  return {
    providerProfileId,
    text: segment.text,
    language: 'en-US',
    speed: mapped.speed,
    stability: 0.5,
    outputFormat: 'wav',
    includeAudibleDisclosure: false, // disclosure on final assembly
    quality: options?.quality ?? 'balanced',
    // Engine-supported controls only (capability-mapped above)
    ...(mapped.exaggeration !== undefined ? { exaggeration: mapped.exaggeration } : {}),
    ...(mapped.cfgWeight !== undefined ? { cfgWeight: mapped.cfgWeight } : {}),
  } as GenerateSpeechInput;
}

// ---------------------------------------------------------------------------
// Single segment generation
// ---------------------------------------------------------------------------

export async function generateDirectorSegment(params: {
  userId: string;
  segment: DirectorSegment;
  voiceId: string;
  providerProfileId?: string;
  quality?: 'fast' | 'balanced' | 'high';
  engine?: string;
  forceRegenerate?: boolean;
  /** Narration job id when called from the full-narration path (ledger linkage). */
  jobId?: string;
}): Promise<SegmentGenerationResult> {
  const startTime = Date.now();
  const { userId, segment, voiceId, quality, forceRegenerate } = params;
  // Engine selection: Pocket TTS is the sole voice engine (the API schema
  // rejects every other value before this point).
  const engine = params.engine ?? 'pocket';

  // --- M19: engine entitlement gate (cache hits also pass through here —
  // the gate is about plan access, not consumption; cached segments charge
  // nothing further below). Every plan includes the Pocket engine.
  const accountingEnabled = !(await userIsAdmin(userId));
  if (accountingEnabled) {
    await assertEngine(userId, engine);
  }

  // Auto-ensure an engine-appropriate provider profile if not provided.
  const resolvedProfileId = params.providerProfileId
    ?? await ensureVoiceProfileForDirector(userId, voiceId, engine);

  // Check cache first (unless forcing regenerate). Fingerprint includes the
  // engine so results from different engines can never collide — historical
  // chatterbox segments keep their fingerprints and stay playable.
  if (!forceRegenerate) {
    const fp = segmentFingerprint(segment, voiceId, engine);
    const cached = await getStorage().exists(
      `users/${userId}/director-segments/${fp}.wav`
    );
    if (cached) {
      const key = `users/${userId}/director-segments/${fp}.wav`;
      log('info', 'director: segment cache hit', { segmentId: segment.id, fp, engine });
      // Report the cached audio's real duration instead of omitting it.
      let durationSeconds: number | undefined;
      try {
        const cachedObject = await getStorage().get(key);
        if (cachedObject) durationSeconds = parseWavInfo(cachedObject.body).durationSeconds;
      } catch {
        // Duration is supplementary metadata — a cache hit remains a hit.
      }
      return {
        segmentId: segment.id,
        status: 'complete',
        audioKey: key,
        durationSeconds,
        generationTimeMs: 0,
      };
    }
  }

  // --- M19: reserve for the NEW synthesis this segment will perform.
  // Cache-aware by construction: cached segments returned above never reach
  // a reservation, so they are never charged. Retry of one failed segment
  // reserves only that segment; already-completed segments are cache hits.
  const reservation = accountingEnabled
    ? await reserveOrThrow({
        userId,
        operation: 'director_generation',
        textLengthChars: segment.text.length,
        engine,
        jobId: params.jobId ?? String(segment.id),
        idempotencyKey: `director-seg:${voiceId}:${segmentFingerprint(segment, voiceId, engine)}${forceRegenerate ? ':force' : ''}`,
        metadata: { segmentId: segment.id, forceRegenerate: Boolean(forceRegenerate) },
      })
    : null;

  try {
    const provider = getProviderForEngine(engine);

    // Preprocess text (pronunciation overrides + normalization)
    const synthesisText = preprocessForSynthesis(
      applyPronunciationOverrides(
        segment.text,
        await buildSynthesisDictionary({
          userId,
          text: segment.text,
          language: 'en-US',
          providerId: engine,
        })
      )
    );

    const input = buildSegmentInput(
      { ...segment, text: synthesisText },
      voiceId,
      resolvedProfileId,
      { quality, engine }
    );

    const result = await provider.generateSpeech(input);

    // Store the segment audio
    const fp = segmentFingerprint(segment, voiceId, engine);
    const storageKey = `users/${userId}/director-segments/${fp}.wav`;
    await getStorage().put(storageKey, result.audio, AUDIO_MIME['wav'], {
      'x-ai-generated': 'true',
      'x-director-segment': String(segment.id),
    });

    const generationTimeMs = Date.now() - startTime;
    log('info', 'director: segment generated', {
      segmentId: segment.id,
      seconds: result.durationSeconds,
      generationTimeMs,
    });

    // M19: settle the reservation against the measured audio duration × the
    // director_generation multiplier. Accounting failures never fail the
    // segment — the audio is already stored and reusable.
    if (reservation) {
      await settleUsage({
        ledgerId: reservation.ledgerId,
        userId,
        operation: 'director_generation',
        durationSeconds: result.durationSeconds,
        metadata: { segmentId: segment.id, jobId: params.jobId ?? null },
      }).catch((err) => {
        log('warn', 'director: usage settlement failed', {
          message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        });
      });
    }

    return {
      segmentId: segment.id,
      status: 'complete',
      audioKey: storageKey,
      durationSeconds: result.durationSeconds,
      generationTimeMs,
    };
  } catch (err) {
    // M19: failed synthesis → release the reservation (Section J).
    if (reservation) {
      await releaseUsage({ ledgerId: reservation.ledgerId, userId, reason: 'director_segment_failed' }).catch(() => undefined);
    }
    const message = err instanceof Error ? err.message.slice(0, 300) : 'Provider error';
    log('warn', 'director: segment generation failed', { segmentId: segment.id, message });
    return {
      segmentId: segment.id,
      status: 'error',
      error: message,
      generationTimeMs: Date.now() - startTime,
    };
  }
}

// ---------------------------------------------------------------------------
// Full narration job management
// ---------------------------------------------------------------------------

export function createNarrationJob(params: {
  userId: string;
  plan: DeliveryPlan;
  voiceId: string;
  providerProfileId?: string;
  quality?: 'fast' | 'balanced' | 'high';
  engine?: string;
}): NarrationJob {
  const job: NarrationJob = {
    id: randomUUID(),
    userId: params.userId,
    status: 'pending',
    planId: params.plan.id,
    voiceId: params.voiceId,
    engine: params.engine ?? 'pocket',
    currentSegment: 0,
    totalSegments: params.plan.segments.length,
    segmentResults: [],
    totalDurationSeconds: 0,
    totalGenerationTimeMs: 0,
    createdAt: new Date().toISOString(),
  };
  narrationJobs.set(job.id, job);
  return job;
}

export function getNarrationJob(jobId: string): NarrationJob | undefined {
  return narrationJobs.get(jobId);
}

export function cancelNarrationJob(jobId: string): boolean {
  const job = narrationJobs.get(jobId);
  if (!job || job.status === 'complete' || job.status === 'error') return false;
  job.status = 'cancelled';
  return true;
}

/**
 * Run a narration job sequentially: generate each segment, then assemble.
 * This is the background worker — called via enqueueJob from the API route.
 */
export async function runNarrationJob(
  jobId: string,
  plan: DeliveryPlan,
  providerProfileId: string | undefined,
  quality?: 'fast' | 'balanced' | 'high',
): Promise<void> {
  const job = narrationJobs.get(jobId);
  if (!job) return;

  job.status = 'generating';

  // Auto-ensure an engine-appropriate profile if not provided. The engine is
  // locked on the job — plan versioning/cancellation must not change it.
  let resolvedProfileId = providerProfileId;
  if (!resolvedProfileId) {
    resolvedProfileId = await ensureVoiceProfileForDirector(job.userId, job.voiceId, job.engine);
  }
  const segmentResults: SegmentGenerationResult[] = [];
  let totalGenTime = 0;

  try {
    for (let i = 0; i < plan.segments.length; i++) {
      if (job.status as string === 'cancelled') {
        log('info', 'director: narration job cancelled', { jobId, atSegment: i + 1 });
        return;
      }

      job.currentSegment = i + 1;
      const segment = plan.segments[i];

      log('info', 'director: generating segment', {
        jobId,
        segment: `${i + 1}/${plan.segments.length}`,
        purpose: segment.purpose,
      });

      const result = await generateDirectorSegment({
        userId: job.userId,
        segment,
        voiceId: job.voiceId,
        providerProfileId: resolvedProfileId,
        quality,
        engine: job.engine,
        jobId,
      });

      segmentResults.push(result);
      totalGenTime += result.generationTimeMs;
      job.segmentResults = [...segmentResults];
      job.totalGenerationTimeMs = totalGenTime;

      // If a segment failed, continue with the rest (partial generation)
      if (result.status === 'error') {
        log('warn', 'director: segment failed, continuing', {
          jobId,
          segmentId: segment.id,
          error: result.error,
        });
      }
    }

    // Assemble completed segments
    const completedSegments = segmentResults.filter((r) => r.status === 'complete');
    if (completedSegments.length === 0) {
      job.status = 'error';
      job.error = 'All segments failed to generate.';
      return;
    }

    if (completedSegments.length < plan.segments.length) {
      job.status = 'generating'; // Will become 'partial' after assembly
    }

    // Assemble
    job.status = 'assembling';
    const assemblyResult = await assembleNarration(
      job.userId,
      plan,
      completedSegments
    );

    job.assembledAudioKey = assemblyResult.storageKey;
    job.assembledAudioUrl = assemblyResult.url;
    job.totalDurationSeconds = assemblyResult.durationSeconds;
    job.status = (completedSegments.length < plan.segments.length ? 'partial' : 'complete') as NarrationJobStatus;

    log('info', 'director: narration complete', {
      jobId,
      segments: `${completedSegments.length}/${plan.segments.length}`,
      totalSeconds: assemblyResult.durationSeconds,
      totalGenTimeMs: totalGenTime,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 300) : 'Assembly error';
    job.status = 'error';
    job.error = message;
    log('warn', 'director: narration job failed', { jobId, message });
  }
}

// ---------------------------------------------------------------------------
// Smart audio assembly
// ---------------------------------------------------------------------------

/**
 * Concatenate completed segment audio (with planned silences) into the final
 * narration WAV and store it. Exported for dedicated assembly-level tests.
 */
export async function assembleNarration(
  userId: string,
  plan: DeliveryPlan,
  segmentResults: SegmentGenerationResult[]
): Promise<{ storageKey: string; url: string; durationSeconds: number }> {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) {
    throw new ApiError(502, 'ASSEMBLY_ERROR', 'FFmpeg is required for audio assembly but is not installed.');
  }

  const dir = await mkdtemp(join(tmpdir(), 'director-'));
  const segmentFiles: string[] = [];

  try {
    // Download each segment audio to temp files. A completed segment whose
    // audio cannot be produced is an integrity failure, not a silent skip:
    // the assembled file must never pretend missing segments don't exist.
    for (let i = 0; i < segmentResults.length; i++) {
      const result = segmentResults[i];
      if (!result.audioKey) {
        throw new ApiError(502, 'ASSEMBLY_ERROR', `Segment ${result.segmentId} is marked complete but has no audio; assembly aborted.`);
      }

      const object = await getStorage().get(result.audioKey);
      if (!object) {
        throw new ApiError(502, 'ASSEMBLY_ERROR', `Segment ${result.segmentId} audio is missing from storage; assembly aborted.`);
      }

      const segmentFile = join(dir, `seg-${i}.wav`);
      await writeFile(segmentFile, object.body);
      segmentFiles.push(segmentFile);

      // Insert silence after this segment (from pauseAfterMs in the plan)
      const planSegment = plan.segments.find((s) => s.id === result.segmentId);
      if (planSegment && planSegment.pauseAfterMs > 0 && i < segmentResults.length - 1) {
        const silenceMs = planSegment.pauseAfterMs;
        const silenceFile = join(dir, `silence-${i}.wav`);
        await generateSilence(ffmpeg, silenceMs, silenceFile);
        segmentFiles.push(silenceFile);
      }
    }

    if (segmentFiles.length === 0) {
      throw new ApiError(502, 'ASSEMBLY_ERROR', 'No segment audio available for assembly.');
    }

    // Concatenate all files using FFmpeg concat
    const outputFile = join(dir, 'assembled.wav');
    const concatList = join(dir, 'concat.txt');
    const listContent = segmentFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n');
    await writeFile(concatList, listContent);

    await new Promise<void>((resolve, reject) => {
      execFile(
        ffmpeg,
        [
          '-y', '-f', 'concat', '-safe', '0',
          '-i', concatList,
          '-acodec', 'pcm_s16le',
          '-ar', '24000', // Match the voice engine's output sample rate
          '-ac', '1',
          outputFile,
        ],
        { timeout: 120_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
        (error) => {
          if (error) reject(new Error(`FFmpeg concat failed: ${error.message.slice(0, 300)}`));
          else resolve();
        }
      );
    });

    // Read assembled audio
    const assembledBuffer = await readFile(outputFile);

    // Store the assembled narration
    const storageKey = `users/${userId}/director-narrations/${randomUUID()}.wav`;
    await getStorage().put(storageKey, assembledBuffer, AUDIO_MIME['wav'], {
      'x-ai-generated': 'true',
      'x-director-narration': 'true',
    });

    // Build signed URL for the client
    const { buildSignedUrl } = await import('../signed-url');
    const url = buildSignedUrl('/api/storage', storageKey, userId, 15 * 60, {
      filename: `director-narration.wav`,
    });

    // Estimate duration from file size (24kHz mono 16-bit = 48000 bytes/sec)
    const durationSeconds = assembledBuffer.length / 48_000;

    return { storageKey, url, durationSeconds };
  } finally {
    // Clean up temp files
    for (const f of segmentFiles) {
      await rm(f, { force: true }).catch(() => {});
    }
    await rm(dir, { force: true, recursive: true }).catch(() => {});
  }
}

/** Generate a silent WAV file of the specified duration using FFmpeg. */
async function generateSilence(ffmpeg: string, durationMs: number, outputFile: string): Promise<void> {
  const durationSec = (durationMs / 1000).toFixed(3);
  return new Promise((resolve, reject) => {
    execFile(
      ffmpeg,
      [
        '-y',
        '-f', 'lavfi',
        '-i', `anullsrc=r=24000:cl=mono`,
        '-t', durationSec,
        '-acodec', 'pcm_s16le',
        outputFile,
      ],
      { timeout: 10_000, windowsHide: true },
      (error) => {
        if (error) reject(new Error(`FFmpeg silence gen failed: ${error.message.slice(0, 200)}`));
        else resolve();
      }
    );
  });
}
