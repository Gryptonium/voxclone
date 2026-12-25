import 'server-only';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../errors';
import { getStorage, type JobStorage } from '../storage';
import { analyzeReferenceQuality, inspectAudio, normalizeToWav } from '../audio';
import type { JobPayload } from '../jobs';

// ===========================================================================
// M19b — CHECKING A HOSTED UPLOAD (generation node side)
//
// The hosted site cannot run FFprobe/FFmpeg, so an uploaded sample waits as
// `pending` while a generation node runs the same checks the desktop app
// runs inline (addVoiceSample): inspect, enforce the length limits,
// normalize to WAV, analyze quality. The verdict goes back through the
// internal jobs API and settleSampleValidation (services/voice.ts) records
// it. No database access here.
// ===========================================================================

export type SampleValidationPayload = JobPayload['sample_validation'];

export type SampleVerdict =
  | {
      ok: true;
      verdict: 'ready';
      format: string;
      durationSeconds: number;
      sampleRate: number | null;
      channels: number | null;
      /** The normalized WAV, or null when FFmpeg was unavailable (raw kept). */
      normalizedStorageKey: string | null;
      normalizedSizeBytes: number;
      warnings: string[];
      meanVolumeDb: number | null;
      maxVolumeDb: number | null;
    }
  | { ok: true; verdict: 'rejected'; reason: string };

function rejected(reason: string): SampleVerdict {
  return { ok: true, verdict: 'rejected', reason };
}

/**
 * Judge one pending upload. Content problems are a `rejected` verdict;
 * only infrastructure faults (storage unreachable) throw.
 */
export async function validateSampleForJob(
  payload: SampleValidationPayload,
  storage: JobStorage = getStorage()
): Promise<SampleVerdict> {
  const object = await storage.get(payload.pendingKey);
  if (!object) return rejected('The uploaded file was not found. Upload it again.');
  const buffer = object.body;

  let info: Awaited<ReturnType<typeof inspectAudio>>;
  try {
    info = await inspectAudio(buffer, payload.filename, payload.mimeType);
  } catch (err) {
    if (err instanceof ApiError) return rejected(err.message);
    throw err;
  }
  if (info.durationSeconds < payload.minSeconds) {
    return rejected(`Each sample must be at least ${payload.minSeconds} seconds long.`);
  }
  if (info.durationSeconds > payload.maxSeconds) {
    return rejected(`Each sample must be at most ${Math.round(payload.maxSeconds / 60)} minutes long.`);
  }

  const { buffer: normalized, normalized: didNormalize } = await normalizeToWav(buffer);
  const quality = await analyzeReferenceQuality(buffer, payload.filename, payload.mimeType);

  let normalizedStorageKey: string | null = null;
  if (didNormalize) {
    normalizedStorageKey = `users/${payload.userId}/voices/${payload.voiceProfileId}/samples/${randomUUID()}.wav`;
    await storage.put(normalizedStorageKey, normalized, 'audio/wav');
  }

  return {
    ok: true,
    verdict: 'ready',
    format: info.format,
    durationSeconds: info.durationSeconds,
    sampleRate: info.sampleRate || null,
    channels: info.channels || null,
    normalizedStorageKey,
    normalizedSizeBytes: didNormalize ? normalized.length : 0,
    warnings: quality.warnings,
    meanVolumeDb: quality.meanVolumeDb,
    maxVolumeDb: quality.maxVolumeDb,
  };
}
