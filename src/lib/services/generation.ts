import 'server-only';
import { randomUUID } from 'node:crypto';
import { prisma } from '../db';
import { ApiError, log } from '../errors';
import { env } from '../env';
import { getProvider, getProviderForEngine } from '../providers';
import { resolveProviderProfileId, parseProviderData } from '../providers/profile-data';
import { resolveEngineForMode } from '../providers/capabilities';
import { getStorage } from '../storage';
import { VOICE_STATUS, GENERATION_STATUS } from '../constants';
import { audit } from '../audit';
import { trackGeneration, removeStorageUsage, getUsageRecord } from '../usage';
import {
  assertFeature,
  assertEngine,
  reserveOrThrow,
  releaseUsage,
  settleUsage,
} from '../enforcement';
import type { BillableOperation } from '../credits';
import { enforceRateLimit, userRateKey } from '../api';
import { userIsAdmin } from '../auth';
import { buildSignedUrl } from '../signed-url';
import { dispatchJob } from '../jobs';
import { isHostedRuntime } from '../runtime';
import { selectReferenceSample, saveEngineVoiceId } from './voice';
import { generationFailure, synthesizeForJob, type GenerationOutcome, type GenerationFailure, type GenerationJobPayload } from './generation-job';
import { preprocessForSynthesis } from '../text-preprocess';
import { applyPronunciationOverrides } from '../pronunciation';
import { buildSynthesisDictionary } from '../pronunciation-lookup';
import type { SynthesisQuality } from '../synthesis-progress';

export interface GenerateInput {
  voiceProfileId: string;
  text: string;
  language: string;
  speed: number;
  stability: number;
  outputFormat: 'wav' | 'mp3';
  includeAudibleDisclosure?: boolean;
  /** Quality/speed tradeoff passed to the provider (defaults to 'balanced'). */
  quality?: SynthesisQuality;
  // --- Engine selection ---
  /** TTS engine to use (Pocket TTS). Defaults to the configured engine. */
  engine?: string;
  /** Generation intent: 'preview' = fast Pocket draft (Pocket forced server-side),
   *  'final' = the selected engine. Defaults to 'final' for legacy callers. */
  mode?: 'preview' | 'final';
  // --- Real delivery controls (optional; forwarded to the provider) ---
  style?: string;
  cfgStrength?: number;
  seed?: number;
  fixDuration?: number;
  targetRms?: number;
  crossFadeDuration?: number;
  removeSilence?: boolean;
  swaySamplingCoef?: number;
  odeMethod?: 'euler' | 'midpoint' | 'rk4';
  pauseProfile?: 'none' | 'short' | 'natural' | 'long';
  pitchSemitones?: number;
  // --- Legacy delivery fields (historical data compatibility; the sole engine's
  // capability map drops unsupported values) ---
  /** Expressiveness/exaggeration (0-1). Historic Chatterbox-era field. */
  exaggeration?: number;
  /** CFG/guidance weight (0-1). Historic Chatterbox-era field. */
  cfgWeight?: number;
  /** Raw natural-language delivery instructions (kept alongside the resolved
   *  settings so history/detail can show what was asked for). */
  deliveryInstructions?: string;
}

/** Stale-processing threshold: a job older than this is presumed interrupted. */
const STALE_PROCESSING_MS = 60 * 60 * 1000;

export async function listGenerations(userId: string, cursor?: string, limit = 20) {
  const take = Math.min(50, Math.max(1, limit));
  const rows = await prisma.speechGeneration.findMany({
    where: { userId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    take: take + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  const hasMore = rows.length > take;
  const items = hasMore ? rows.slice(0, take) : rows;
  return { items, nextCursor: hasMore ? items[items.length - 1]?.id : null };
}

export async function getOwnedGeneration(userId: string, id: string) {
  const generation = await prisma.speechGeneration.findFirst({
    where: { id, userId, deletedAt: null },
  });
  if (!generation) throw new ApiError(404, 'NOT_FOUND', 'Generation not found.');
  return generation;
}

/**
 * Mark any `processing` rows older than an hour as failed. Jobs only survive
 * in the process that started them, so a server restart mid-synthesis would
 * otherwise leave generations stuck in `processing` forever. Called on every
 * submit and poll.
 *
 * Hosted (M19b): jobs live in the D1 queue, not in a process, so instead the
 * queue's abandoned jobs are failed and settled — which also releases their
 * reservations when no generation node is online.
 */
export async function sweepStaleGenerations(): Promise<void> {
  if (isHostedRuntime()) {
    const { reapAbandonedJobs } = await import('../job-settle');
    await reapAbandonedJobs();
    return;
  }
  const cutoff = new Date(Date.now() - STALE_PROCESSING_MS);
  await prisma.speechGeneration.updateMany({
    where: { status: GENERATION_STATUS.PROCESSING, createdAt: { lt: cutoff } },
    data: {
      status: GENERATION_STATUS.FAILED,
      error: 'Interrupted: the server restarted while this generation was processing. Try again.',
    },
  });
}

async function enforceUsageLimits(userId: string, ip: string): Promise<void> {
  // Administrators are exempt from usage caps so the platform can be run
  // free of charge by its own operators.
  if (await userIsAdmin(userId)) return;
  await enforceRateLimit('generate', userRateKey(userId, ip), env.VOCLONE_GENERATIONS_PER_HOUR, 60 * 60 * 1000);
  await enforceRateLimit('generate:daily', userId, env.VOCLONE_GENERATIONS_PER_DAY, 24 * 60 * 60 * 1000);
  const usage = await getUsageRecord(userId);
  if (usage.generations >= env.VOCLONE_MONTHLY_GENERATION_LIMIT) {
    throw new ApiError(
      403,
      'MONTHLY_LIMIT_REACHED',
      `You have reached the monthly generation limit of ${env.VOCLONE_MONTHLY_GENERATION_LIMIT}.`
    );
  }
}

/**
 * Queue speech generation and return immediately.
 *
 * Requires an owned, ready voice profile with a consent record. The request
 * is validated synchronously (errors still surface as 4xx), then a `processing`
 * row is inserted and synthesis runs in a background job (see
 * src/lib/jobs.ts). Clients poll GET /api/generations/{id} until the row
 * flips to `complete` or `failed`.
 */
export async function createGeneration(userId: string, input: GenerateInput, ip: string, req?: Request) {
  await sweepStaleGenerations();

  const profile = await prisma.voiceProfile.findFirst({
    where: { id: input.voiceProfileId, userId, deletedAt: null },
  });
  if (!profile) throw new ApiError(404, 'NOT_FOUND', 'Voice profile not found.');

  const consent = await prisma.consentRecord.findUnique({ where: { voiceProfileId: profile.id } });
  if (!consent) {
    throw new ApiError(
      403,
      'CONSENT_REQUIRED',
      'This voice profile has no consent record. Confirm ownership or authorization before generating speech.'
    );
  }

  // Hosted (M19b): samples are checked by a generation node after upload, so
  // a voice can exist with none checked yet. The engine clone happens in the
  // generation job itself (lazy registration), so no provider id is needed.
  const hosted = isHostedRuntime();
  if (hosted) {
    const ready = await prisma.voiceSample.count({
      where: { voiceProfileId: profile.id, deletedAt: null, status: 'ready' },
    });
    if (ready === 0) {
      throw new ApiError(
        409,
        'NO_READY_SAMPLE',
        'This voice has no checked samples yet. Wait for its samples to be checked, or upload a new one.'
      );
    }
  }
  if (profile.status !== VOICE_STATUS.READY) {
    throw new ApiError(409, 'VOICE_NOT_READY', `This voice profile is ${profile.status}. Wait for processing to complete.`);
  }
  if (!hosted && !profile.providerProfileId) {
    throw new ApiError(409, 'VOICE_NOT_READY', 'Provider profile is not initialized.');
  }

  // Resolve the requested engine to a concrete provider. The selected engine
  // must already have a voice registration (providerData or legacy id) —
  // registration happens at sample upload / voice creation, and
  // ensureVoiceForEngine can be used lazily where the flow allows it.
  // Preview mode ALWAYS synthesizes with Pocket (the fast CPU engine) —
  // enforced here, server-side, so a client can never mislabel a preview or
  // route it through another engine. Final mode uses the selected engine.
  const mode = input.mode ?? 'final';
  const engine = resolveEngineForMode(mode, input.engine ?? profile.providerName ?? env.VOICE_PROVIDER);

  const text = input.text.trim();
  const textLength = [...text].length;
  if (textLength < env.VOCLONE_MIN_TEXT_LENGTH) {
    throw new ApiError(400, 'TEXT_TOO_SHORT', `Text must be at least ${env.VOCLONE_MIN_TEXT_LENGTH} characters.`);
  }
  if (textLength > env.VOCLONE_MAX_TEXT_LENGTH) {
    throw new ApiError(400, 'TEXT_TOO_LONG', `Text must be at most ${env.VOCLONE_MAX_TEXT_LENGTH} characters.`);
  }

  await enforceUsageLimits(userId, ip);

  // --- M19 enforcement (server-side, additive) ---
  // Entitlements resolve through the centralized service; no plan branching.
  // Admins are exempt from commercial gating so the platform stays runnable
  // by its own operators.
  // The `processing` row id is generated up front so the M19 reservation can
  // carry it (generationId + idempotency key) BEFORE the row is created.
  const generationId = randomUUID();
  const provider = getProviderForEngine(engine);

  // Synthesis copy of the text: pronunciation lookups first (user overrides →
  // cache → context-aware heteronyms → local dictionary → optional external
  // API → original), then preprocessing (numbers, dates, currency,
  // sentence-boundary spacing). The row keeps the user's original text — only
  // what the provider synthesizes is transformed.
  const resolveSynthesisText = async (): Promise<string> => {
    const resolved = preprocessForSynthesis(
      applyPronunciationOverrides(
        text,
        await buildSynthesisDictionary({ userId, text, language: input.language, providerId: provider.id })
      )
    );
    if (resolved !== text) {
      log('info', 'synthesis text preprocessed', { id: generationId, charsBefore: text.length, charsAfter: resolved.length });
    }
    return resolved;
  };
  // Hosted: resolved now, while the database is at hand — the generation node
  // never reads it. On Node it stays in the background job (the lookups can
  // wait on the network, and the submit must return right away).
  const hostedSynthesisText = hosted ? await resolveSynthesisText() : null;

  let reservation: { ledgerId: string; replayed: boolean } | null = null;
  if (!(await userIsAdmin(userId))) {
    await assertFeature(userId, 'studio');
    await assertEngine(userId, engine);
    // 'generation' for finals, 'preview' for the Pocket-forced preview mode.
    const operation: BillableOperation = mode === 'preview' ? 'preview' : 'generation';
    // Reserve BEFORE synthesis (Section J: CHECK → RESERVE → GENERATE →
    // SETTLE). Idempotency key ties the reservation to this generation row,
    // so a client retry can never double-charge.
    const r = await reserveOrThrow({
      userId,
      operation,
      textLengthChars: textLength,
      engine,
      generationId,
      idempotencyKey: `studio-gen:${generationId}`,
      metadata: { mode, quality: input.quality ?? 'balanced' },
    });
    reservation = { ledgerId: r.ledgerId, replayed: r.replayed };
  }

  const includeDisclosure = input.includeAudibleDisclosure ?? env.VOCLONE_REQUIRE_AUDIBLE_DISCLOSURE;
  const engineProfileId = resolveProviderProfileId(
    engine,
    profile.providerName,
    profile.providerProfileId,
    parseProviderData(profile.providerData),
  );

  // Insert the `processing` row up front so clients can poll immediately and
  // the history page reflects the attempt even while it is queued.
  const generation = await prisma.speechGeneration.create({
    data: {
      id: generationId,
      userId,
      voiceProfileId: profile.id,
      voiceProfileName: profile.name,
      text,
      textLength,
      language: input.language,
      speed: input.speed,
      stability: input.stability,
      // Delivery controls actually applied (the effective values the studio
      // sent after resolving instructions) — recorded so history and the
      // generation detail can show which delivery settings took effect.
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
      // The raw instructions the user typed (trimmed), kept so history and the
      // generation detail can show what was asked for next to what was used.
      deliveryInstructions: input.deliveryInstructions?.trim() || null,
      quality: input.quality ?? 'balanced',
      outputFormat: input.outputFormat,
      storageKey: '',
      sizeBytes: 0,
      durationSeconds: 0,
      providerName: provider.id,
      disclosureIncluded: includeDisclosure,
      status: GENERATION_STATUS.PROCESSING,
      kind: mode,
    },
  });

  await audit({
    userId,
    action: 'generation.start',
    resourceType: 'generation',
    resourceId: generation.id,
    req,
    metadata: { voiceProfileName: profile.name, textLength },
  });

  // A voice not yet registered with this engine is registered by the job,
  // from the profile's best ready sample.
  let registration: GenerationJobPayload['registration'] = null;
  if (!engineProfileId) {
    const samples = await prisma.voiceSample.findMany({
      where: { voiceProfileId: profile.id, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    registration = {
      voiceProfileId: profile.id,
      name: profile.name,
      speakerName: profile.speakerName,
      sample: selectReferenceSample(samples),
    };
  }

  const payload: GenerationJobPayload = {
    generationId: generation.id,
    userId,
    engine,
    providerProfileId: engineProfileId,
    registration,
    synthesisText: hostedSynthesisText ?? text,
    input,
    includeDisclosure,
    requireDisclosure: isHostedRuntime(),
  };

  // Fire-and-forget: the caller gets the `processing` row back right away and
  // the synthesis result lands on the same row when the job finishes —
  // in-process on Node, via a generation node on the hosted site. The
  // reservation is found again on settle through its idempotency key.
  await dispatchJob('generation', payload, {
    idempotencyKey: `generation:${generation.id}`,
    local: async () => {
      if (!(await generationReadyToSynthesize(generation.id))) return;
      let synthesisText: string;
      try {
        synthesisText = await resolveSynthesisText();
      } catch (err) {
        await settleGenerationJob(generation.id, generationFailure('SYNTHESIS_FAILED', err, 'Provider error'));
        return;
      }
      await settleGenerationJob(generation.id, await synthesizeForJob({ ...payload, synthesisText }));
    },
  });

  return generation;
}

/** The M19 reservation made for a generation on submit (none for admins). */
async function reservationLedgerId(generationId: string): Promise<string | null> {
  const entry = await prisma.usageLedger.findUnique({
    where: { idempotencyKey: `studio-gen:${generationId}` },
    select: { id: true },
  });
  return entry?.id ?? null;
}

/**
 * Check, just before synthesis, that the generation still wants it. The user
 * may have deleted it while it was queued, or the stale-row sweep may have
 * already marked it failed (server restart or a >1h queue backlog) — don't
 * resurrect either. When it is gone the reservation is released rather than
 * silently stranding credits.
 */
export async function generationReadyToSynthesize(generationId: string): Promise<boolean> {
  const row = await prisma.speechGeneration.findUnique({
    where: { id: generationId },
    select: { userId: true, deletedAt: true, status: true },
  });
  if (row && !row.deletedAt && row.status === GENERATION_STATUS.PROCESSING) return true;

  log('info', 'generation job skipped (row gone or no longer processing)', { id: generationId });
  const ledgerId = await reservationLedgerId(generationId);
  if (row && ledgerId) {
    await releaseUsage({ ledgerId, userId: row.userId, reason: 'generation_deleted_or_swept' }).catch(() => undefined);
  }
  return false;
}

/**
 * Database half of a generation: record the synthesis outcome on the row,
 * settle or release the M19 reservation, persist a new engine registration,
 * and audit. Runs where the database is — in-process on Node, inside the
 * internal jobs API's complete/fail routes on the hosted site. All side
 * effects complete before the row flips, so a poller that sees `complete`
 * can trust the audio exists and usage is tracked.
 */
export async function settleGenerationJob(
  generationId: string,
  result: GenerationOutcome | GenerationFailure
): Promise<void> {
  const row = await prisma.speechGeneration.findUnique({
    where: { id: generationId },
    select: { userId: true, voiceProfileId: true, voiceProfileName: true, kind: true },
  });
  if (!row) {
    log('warn', 'generation settle skipped (row not found)', { id: generationId });
    return;
  }
  const { userId } = row;
  const ledgerId = await reservationLedgerId(generationId);

  // A registration made by the job is kept even when synthesis then failed,
  // so the next attempt does not clone the voice again.
  if (result.registration && row.voiceProfileId) {
    const { engine, providerProfileId } = result.registration;
    await saveEngineVoiceId(row.voiceProfileId, engine, providerProfileId).catch((err) => {
      log('warn', 'engine voice id persistence failed', {
        message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
      });
    });
  }

  if (!result.ok) {
    if (result.code === 'VOICE_REGISTRATION_FAILED') {
      // M19: the operation never synthesized — release the reservation.
      if (ledgerId) {
        await releaseUsage({ ledgerId, userId, reason: 'voice_registration_failed' }).catch(() => undefined);
      }
      await prisma.speechGeneration.updateMany({
        where: { id: generationId, deletedAt: null, status: GENERATION_STATUS.PROCESSING },
        data: { status: GENERATION_STATUS.FAILED, error: result.message },
      });
      return;
    }
    await audit({
      userId,
      action: 'generation.failed',
      resourceType: 'generation',
      resourceId: generationId,
      metadata: { voiceProfileName: row.voiceProfileName },
    });
    await prisma.speechGeneration.updateMany({
      where: { id: generationId, deletedAt: null, status: GENERATION_STATUS.PROCESSING },
      data: { status: GENERATION_STATUS.FAILED, error: result.message, storageKey: '', sizeBytes: 0, durationSeconds: 0 },
    });
    // M19: failed generation produced no usable output — release the
    // reservation so the balance is restored (Section J failure semantics).
    if (ledgerId) {
      await releaseUsage({ ledgerId, userId, reason: 'generation_failed', metadata: { message: result.message } }).catch(
        () => undefined
      );
    }
    log('warn', 'generation failed', { id: generationId, code: result.code, message: result.message });
    return;
  }

  // Usage tracking must never fail the job (the row may already be deleted
  // if the user removed the generation while it was synthesizing).
  await trackGeneration(userId, result.durationSeconds, result.sizeBytes).catch((err) => {
    log('warn', 'usage tracking failed', {
      message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
    });
  });

  // M19 accounting: settle the reservation against the measured audio
  // duration × the operation multiplier; the unused reservation is released
  // back. Accounting failures never fail the job itself.
  if (ledgerId) {
    await settleUsage({
      ledgerId,
      userId,
      operation: row.kind === 'preview' ? 'preview' : 'generation',
      durationSeconds: result.durationSeconds,
      metadata: { generationId },
    }).catch((err) => {
      log('warn', 'usage settlement failed', {
        message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
      });
    });
  }
  await audit({
    userId,
    action: 'generation.create',
    resourceType: 'generation',
    resourceId: generationId,
    metadata: { voiceProfileName: row.voiceProfileName, format: result.format, seconds: result.durationSeconds },
  });

  // updateMany instead of update: if the row was deleted or swept meanwhile,
  // this no-ops instead of throwing or resurrecting a failed row. The
  // `status: processing` filter guarantees a swept row stays failed.
  await prisma.speechGeneration.updateMany({
    where: { id: generationId, deletedAt: null, status: GENERATION_STATUS.PROCESSING },
    data: {
      status: GENERATION_STATUS.COMPLETE,
      outputFormat: result.format,
      storageKey: result.storageKey,
      sizeBytes: result.sizeBytes,
      durationSeconds: Math.round(result.durationSeconds * 100) / 100,
      disclosureIncluded: result.disclosureApplied,
      synthesisSeconds: Math.round(result.synthesisSeconds * 100) / 100,
      error: null,
    },
  });
  log('info', 'generation complete', {
    id: generationId,
    seconds: Math.round(result.durationSeconds * 100) / 100,
    format: result.format,
  });
}

export function generationAudioUrl(generation: { id: string; storageKey: string; userId: string; outputFormat: string }, opts?: { download?: boolean }): string {
  return buildSignedUrl('/api/storage', generation.storageKey, generation.userId, 15 * 60, {
    download: opts?.download,
    filename: `voxclone-ai-${generation.id.slice(0, 8)}.${generation.outputFormat}`,
  });
}

export async function deleteGeneration(userId: string, id: string, req?: Request) {
  const generation = await getOwnedGeneration(userId, id);
  if (generation.storageKey) {
    await getStorage().delete(generation.storageKey).catch(() => undefined);
  }
  await prisma.speechGeneration.update({ where: { id }, data: { deletedAt: new Date() } });
  await removeStorageUsage(userId, generation.sizeBytes);
  await audit({
    userId,
    action: 'generation.delete',
    resourceType: 'generation',
    resourceId: id,
    req,
    metadata: { format: generation.outputFormat, seconds: generation.durationSeconds },
  });
}
