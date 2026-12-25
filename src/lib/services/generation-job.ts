import 'server-only';
import { randomUUID } from 'node:crypto';
import { log } from '../errors';
import { getProviderForEngine } from '../providers';
import { getStorage, type JobStorage } from '../storage';
import { AUDIO_MIME, AUDIO_EXT } from '../constants';
import { registerVoiceWithEngine } from './voice';
import type { JobPayload } from '../jobs';
import type { GenerateSpeechInput } from '../providers/types';

// ===========================================================================
// M19b — THE SYNTHESIS HALF OF A GENERATION
//
// Everything that makes the audio and nothing that touches the database:
// register the voice with the engine if needed, synthesize, apply the
// disclosure, write the audio to storage. On Node it runs in-process right
// before settleGenerationJob (services/generation.ts); on the hosted site a
// generation node runs it and reports the outcome through the internal jobs
// API, where the Worker settles. This module must not import Prisma —
// tests/integration/generation-split.test.ts checks.
// ===========================================================================

export type GenerationJobPayload = JobPayload['generation'];

/** A voice this job registered with an engine; saved on settle, even on failure. */
export interface EngineRegistration {
  engine: string;
  providerProfileId: string;
}

export interface GenerationOutcome {
  ok: true;
  storageKey: string;
  format: string;
  sizeBytes: number;
  durationSeconds: number;
  /** Provider wall time, for the time-remaining calibration. */
  synthesisSeconds: number;
  disclosureApplied: boolean;
  registration: EngineRegistration | null;
}

export type GenerationFailureCode =
  | 'VOICE_REGISTRATION_FAILED'
  | 'SYNTHESIS_FAILED'
  | 'DISCLOSURE_UNAVAILABLE'
  /** Hosted: no generation node finished the job (abandoned in the queue). */
  | 'NODE_UNAVAILABLE';

export interface GenerationFailure {
  ok: false;
  code: GenerationFailureCode;
  message: string;
  registration: EngineRegistration | null;
}

export function generationFailure(
  code: GenerationFailureCode,
  err: unknown,
  fallback: string,
  registration: EngineRegistration | null = null
): GenerationFailure {
  return { ok: false, code, message: err instanceof Error ? err.message.slice(0, 300) : fallback, registration };
}

/** Synthesize and store one generation. Never throws: failures are returned. */
export async function synthesizeForJob(
  payload: GenerationJobPayload,
  storage: JobStorage = getStorage()
): Promise<GenerationOutcome | GenerationFailure> {
  const { input, includeDisclosure } = payload;

  // Lazily register the voice with the engine the first time it is used.
  let providerProfileId = payload.providerProfileId;
  let registration: EngineRegistration | null = null;
  if (!providerProfileId) {
    try {
      const reg = payload.registration;
      if (!reg?.sample) throw new Error('No ready audio samples found for this voice profile.');
      providerProfileId = await registerVoiceWithEngine({
        userId: payload.userId,
        engine: payload.engine,
        name: reg.name,
        speakerName: reg.speakerName,
        sample: reg.sample,
        storage,
      });
      registration = { engine: payload.engine, providerProfileId };
    } catch (err) {
      return generationFailure('VOICE_REGISTRATION_FAILED', err, 'Voice registration with the selected engine failed.');
    }
  }

  try {
    // Measure the provider wall time so the estimated-time-remaining model
    // can be calibrated from real legacy-era throughput (see synthesis-calibration.ts).
    const synthesisStartedAt = Date.now();
    const result = await getProviderForEngine(payload.engine).generateSpeech({
      providerProfileId,
      text: payload.synthesisText,
      language: input.language,
      speed: input.speed,
      stability: input.stability,
      outputFormat: input.outputFormat,
      includeAudibleDisclosure: includeDisclosure,
      quality: input.quality,
      style: input.style,
      cfgStrength: input.cfgStrength,
      seed: input.seed,
      fixDuration: input.fixDuration,
      targetRms: input.targetRms,
      crossFadeDuration: input.crossFadeDuration,
      removeSilence: input.removeSilence,
      swaySamplingCoef: input.swaySamplingCoef,
      odeMethod: input.odeMethod,
      pauseProfile: input.pauseProfile,
      pitchSemitones: input.pitchSemitones,
    } as unknown as GenerateSpeechInput);
    const synthesisSeconds = (Date.now() - synthesisStartedAt) / 1000;

    // Hosted fails closed: audio whose requested chime was not confirmed is
    // never stored or delivered.
    if (payload.requireDisclosure && includeDisclosure && result.audibleDisclosureApplied !== true) {
      log('warn', 'generation refused: audible disclosure unavailable', { id: payload.generationId });
      return {
        ok: false,
        code: 'DISCLOSURE_UNAVAILABLE',
        message: 'The audible AI disclosure could not be added to this audio, so it was not delivered. Try again.',
        registration,
      };
    }

    const ext = AUDIO_EXT[result.format] ?? '.wav';
    const storageKey = `users/${payload.userId}/generations/${randomUUID()}${ext}`;
    await storage.put(storageKey, result.audio, AUDIO_MIME[result.format] ?? 'audio/wav', {
      'x-ai-generated': 'true',
    });

    return {
      ok: true,
      storageKey,
      format: result.format,
      sizeBytes: result.audio.length,
      durationSeconds: result.durationSeconds,
      synthesisSeconds,
      disclosureApplied: result.audibleDisclosureApplied ?? includeDisclosure,
      registration,
    };
  } catch (err) {
    return generationFailure('SYNTHESIS_FAILED', err, 'Provider error', registration);
  }
}
