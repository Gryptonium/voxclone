import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { prisma } from '../db';
import { ApiError, log } from '../errors';
import { env } from '../env';
import { getProvider, getProviderForEngine } from '../providers';
import {
  parseProviderData,
  serializeProviderData,
  resolveProviderProfileId,
  type ProviderData,
} from '../providers/profile-data';
import { getStorage, sanitizeFilename, type JobStorage } from '../storage';
import { AUDIO_EXT, AUTHORIZATION_TYPE_LABELS, VOICE_STATUS } from '../constants';
import { checkImpersonationRisk } from '../safety';
import { audit } from '../audit';
import { addStorageUsage, assertStorageQuota, removeStorageUsage } from '../usage';
import { assertVoiceCapacity } from '../enforcement';
import { getClientIp, getUserAgent } from '../request';
import { analyzeReferenceQuality, checkMagicBytes, detectFormat, inspectAudio, normalizeToWav } from '../audio';
import { isHostedRuntime } from '../runtime';
import { dispatchJob } from '../jobs';
import { validateSampleForJob, type SampleValidationPayload, type SampleVerdict } from './sample-validation';
import type { GenerationFailure } from './generation-job';
import type { AuthorizationType } from '../constants';

// ------------------------------------------------------------------ helpers
export async function getOwnedVoiceProfile(userId: string, id: string) {
  const profile = await prisma.voiceProfile.findFirst({
    where: { id, userId, deletedAt: null },
    include: {
      samples: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
      consent: true,
    },
  });
  if (!profile) throw new ApiError(404, 'NOT_FOUND', 'Voice profile not found.');
  return profile;
}

function assertNotImpersonation(...texts: string[]): void {
  const risk = checkImpersonationRisk(...texts);
  if (risk.blocked) {
    throw new ApiError(
      422,
      'IMPERSONATION_BLOCKED',
      'This name appears to reference a public figure or another person. VoxClone only permits voices you own or have explicit authorization to use.',
      { terms: risk.matchedTerms, phrases: risk.flaggedPhrases }
    );
  }
}

function formatAudioTypeLabel(type: string): string {
  return AUTHORIZATION_TYPE_LABELS[type as AuthorizationType] ?? type;
}

// ------------------------------------------------------------------ profiles
/**
 * Ensure the given voice profile is registered with the requested engine.
 * Multi-engine: each engine gets its own provider voice id stored in the
 * profile's providerData JSON (the legacy top-level providerProfileId stays
 * bound to the engine that created the profile and is never clobbered).
 * Returns the providerProfileId ready for generation with that engine.
 */
export async function ensureVoiceForEngine(
  userId: string,
  voiceId: string,
  engine: string,
): Promise<string> {
  const profile = await getOwnedVoiceProfile(userId, voiceId);
  if (profile.status === 'pending' || profile.sampleCount === 0) {
    throw new ApiError(409, 'VOICE_NOT_READY', 'This voice profile has no uploaded samples yet.');
  }

  const data = parseProviderData(profile.providerData);
  const existing = resolveProviderProfileId(engine, profile.providerName, profile.providerProfileId, data);

  // Verify the engine still knows this voice (self-heals engine-side wipes).
  if (existing) {
    try {
      const provider = getProviderForEngine(engine);
      const status = await provider.getVoiceProfileStatus(existing);
      if (status.status === 'ready') return existing;
      log('info', 'voice: engine-side voice expired, re-registering', { voiceId, engine });
    } catch {
      log('info', 'voice: engine unreachable during voice check — will retry at generation', { voiceId, engine });
      // Server down: keep the stored id. Generation will surface a clear
      // provider error; wiping the id here would needlessly force re-cloning.
      return existing;
    }
  }

  // Register with the engine from the profile's best sample.
  const bestSample = selectReferenceSample(profile.samples);
  if (!bestSample) {
    throw new ApiError(409, 'VOICE_NOT_READY', 'No ready audio samples found for this voice profile.');
  }
  const providerProfileId = await registerVoiceWithEngine({
    userId,
    engine,
    name: profile.name,
    speakerName: profile.speakerName,
    sample: bestSample,
  });
  await saveEngineVoiceId(voiceId, engine, providerProfileId);

  log('info', 'voice: registered with engine', { voiceId, engine, providerProfileId });
  return providerProfileId;
}

/** A voice's sample to register with an engine: the reference the engine clones. */
export interface ReferenceSample {
  id: string;
  /** The normalized WAV when there is one, else the original upload. */
  storageKey: string;
  durationSeconds: number;
  format: string;
}

/** The best ready sample (normalized preferred), or null when none is ready. */
export function selectReferenceSample(
  samples: Array<{
    id: string;
    status: string;
    storageKey: string;
    normalizedStorageKey: string | null;
    durationSeconds: number;
    format: string;
  }>
): ReferenceSample | null {
  const best =
    samples.find((s) => s.status === 'ready' && s.normalizedStorageKey) ??
    samples.find((s) => s.status === 'ready');
  if (!best) return null;
  return {
    id: best.id,
    storageKey: best.normalizedStorageKey || best.storageKey,
    durationSeconds: best.durationSeconds,
    format: best.format,
  };
}

/**
 * Register a voice with an engine from one reference sample read from
 * storage. No database access — the M19b generation node runs this.
 */
export async function registerVoiceWithEngine(opts: {
  userId: string;
  engine: string;
  name: string;
  speakerName: string;
  sample: ReferenceSample;
  /** The generation node reads through the site; everyone else, directly. */
  storage?: JobStorage;
}): Promise<string> {
  const object = await (opts.storage ?? getStorage()).get(opts.sample.storageKey);
  if (!object) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Could not read the voice sample audio file.');
  }
  const result = await getProviderForEngine(opts.engine).createVoiceProfile({
    externalUserId: opts.userId,
    name: opts.name,
    speakerName: opts.speakerName,
    samples: [{
      id: opts.sample.id,
      durationSeconds: opts.sample.durationSeconds,
      format: opts.sample.format,
      readAudio: async () => object.body,
    }],
  });
  if (result.status.status !== 'ready') {
    throw new ApiError(502, 'PROVIDER_ERROR', `Voice registration returned status: ${result.status.status}. ${result.status.detail ?? ''}`);
  }
  return result.providerProfileId;
}

/** Persist a voice's per-engine id (never touching the legacy fields). */
export async function saveEngineVoiceId(voiceId: string, engine: string, providerProfileId: string): Promise<void> {
  const profile = await prisma.voiceProfile.findFirst({
    where: { id: voiceId, deletedAt: null },
    select: { providerData: true },
  });
  if (!profile) return;
  const nextData: ProviderData = {
    ...parseProviderData(profile.providerData),
    [engine]: { providerProfileId, providerName: engine, updatedAt: new Date().toISOString() },
  };
  await prisma.voiceProfile.updateMany({
    where: { id: voiceId, deletedAt: null },
    data: { providerData: serializeProviderData(nextData) },
  });
}

export async function createVoiceProfile(
  userId: string,
  input: { name: string; speakerName: string; description?: string; language: string },
  req?: Request
) {
  // M19 Section O: plan voice limit, enforced server-side before any
  // provider call. Downgrades never delete existing voices — only NEW
  // creations are denied when the plan is at capacity.
  await assertVoiceCapacity(userId);

  assertNotImpersonation(input.name, input.speakerName, input.description ?? '');

  const provider = getProvider();
  const providerResult = await provider.createVoiceProfile({
    externalUserId: userId,
    name: input.name,
    speakerName: input.speakerName,
    samples: [],
  });

  const profile = await prisma.voiceProfile.create({
    data: {
      userId,
      name: input.name,
      speakerName: input.speakerName,
      description: input.description?.trim() || null,
      language: input.language,
      providerName: provider.id,
      providerProfileId: providerResult.providerProfileId,
      providerStatus: providerResult.status.status,
      status: providerResult.status.status === 'ready' ? VOICE_STATUS.READY : VOICE_STATUS.PENDING,
    },
  });

  await audit({
    userId,
    action: 'voice_profile.create',
    resourceType: 'voice_profile',
    resourceId: profile.id,
    req,
    metadata: { provider: provider.id },
  });
  return profile;
}

export async function listVoiceProfiles(userId: string) {
  return prisma.voiceProfile.findMany({
    where: { userId, deletedAt: null },
    include: {
      samples: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
      consent: true,
    },
    orderBy: { createdAt: 'desc' },
  });
}

export async function refreshVoiceProfileStatus(userId: string, id: string, req?: Request) {
  const profile = await getOwnedVoiceProfile(userId, id);

  // Self-heal: a failed clone is retried on refresh so transient provider
  // errors (server hiccup, brief outage, misencoded multipart) recover
  // without re-uploading the samples. The retry re-runs the full clone from
  // the profile's current samples; on success the profile flips to ready with
  // a fresh provider voice id.
  if (profile.status === VOICE_STATUS.FAILED && profile.sampleCount > 0) {
    try {
      const updated = await cloneProviderVoice(profile, userId);
      await audit({
        userId,
        action: 'voice_profile.clone_retry',
        resourceType: 'voice_profile',
        resourceId: id,
        req,
        metadata: { ok: true, provider: updated.providerName },
      });
      return updated;
    } catch (err) {
      const message = err instanceof Error ? err.message.slice(0, 300) : 'Provider error';
      // Re-record the failure only if the profile still exists — a profile
      // deleted mid-retry must not be resurrected to failed.
      const updated = await prisma.voiceProfile.updateMany({
        where: { id, deletedAt: null },
        data: { status: VOICE_STATUS.FAILED, providerError: message },
      });
      if (updated.count === 0) {
        throw new ApiError(404, 'NOT_FOUND', 'Voice profile not found.');
      }
      const fresh = await prisma.voiceProfile.findUniqueOrThrow({ where: { id } });
      await audit({
        userId,
        action: 'voice_profile.clone_retry',
        resourceType: 'voice_profile',
        resourceId: id,
        req,
        metadata: { ok: false, message: message.slice(0, 200) },
      });
      return fresh;
    }
  }

  if (!profile.providerProfileId) {
    throw new ApiError(409, 'VOICE_NOT_READY', 'Provider profile is not initialized yet.');
  }
  const provider = getProvider();
  const status = await provider.getVoiceProfileStatus(profile.providerProfileId);
  const next = status.status === 'ready' ? VOICE_STATUS.READY : status.status === 'failed' ? VOICE_STATUS.FAILED : VOICE_STATUS.PROCESSING;
  const updated = await prisma.voiceProfile.update({
    where: { id },
    data: { providerStatus: status.status, providerError: status.status === 'failed' ? (status.detail ?? null) : null, status: next },
  });
  await audit({
    userId,
    action: 'voice_profile.status_refresh',
    resourceType: 'voice_profile',
    resourceId: id,
    req,
    metadata: { providerStatus: status.status },
  });
  return updated;
}

/**
 * Rebuild the provider-side clone from the profile's current samples.
 * Providers read the sample bytes via `readAudio` (preferring the normalized
 * WAV) and replace any previously created remote voice through
 * `existingProviderProfileId`. Throws on provider rejection — callers decide
 * how to record the failure.
 */
async function cloneProviderVoice(
  profile: { id: string; name: string; speakerName: string; providerProfileId: string | null },
  userId: string
) {
  const provider = getProvider();
  const storage = getStorage();
  const allSamples = await prisma.voiceSample.findMany({ where: { voiceProfileId: profile.id, deletedAt: null } });
  if (allSamples.length === 0) {
    throw new ApiError(409, 'VOICE_NOT_READY', 'No voice samples available to clone.');
  }
  const result = await provider.createVoiceProfile({
    externalUserId: userId,
    name: profile.name,
    speakerName: profile.speakerName,
    existingProviderProfileId: profile.providerProfileId ?? undefined,
    samples: allSamples.map((s) => ({
      id: s.id,
      durationSeconds: s.durationSeconds,
      format: s.format,
      sha256: s.sha256,
      readAudio: async () => {
        const key = s.normalizedStorageKey ?? s.storageKey;
        const object = await storage.get(key);
        return object?.body ?? Buffer.alloc(0);
      },
    })),
  });
  const providerStatus = result.status.status === 'ready' ? VOICE_STATUS.READY : VOICE_STATUS.PROCESSING;
  // updateMany with a deletedAt guard instead of update: if the profile was
  // deleted while the clone was in flight, this no-ops instead of resurrecting
  // a soft-deleted row. An untouched row means the profile is gone — the
  // caller treats that as not-found.
  const updated = await prisma.voiceProfile.updateMany({
    where: { id: profile.id, deletedAt: null },
    data: {
      providerProfileId: result.providerProfileId,
      providerStatus: result.status.status,
      providerError: null,
      status: providerStatus,
    },
  });
  if (updated.count === 0) {
    throw new ApiError(404, 'NOT_FOUND', 'Voice profile not found.');
  }
  const fresh = await prisma.voiceProfile.findUniqueOrThrow({ where: { id: profile.id } });
  return fresh;
}

// ------------------------------------------------------------------ samples
export async function addVoiceSample(
  userId: string,
  voiceProfileId: string,
  input: { filename: string; mime: string; buffer: Buffer },
  req?: Request
) {
  const profile = await getOwnedVoiceProfile(userId, voiceProfileId);

  const existingCount = await prisma.voiceSample.count({
    where: { voiceProfileId, deletedAt: null },
  });
  if (existingCount >= env.VOCLONE_MAX_SAMPLES_PER_PROFILE) {
    throw new ApiError(400, 'TOO_MANY_SAMPLES', `Each voice profile allows up to ${env.VOCLONE_MAX_SAMPLES_PER_PROFILE} samples.`);
  }
  if (input.buffer.length > env.VOCLONE_MAX_SAMPLE_BYTES) {
    throw new ApiError(
      400,
      'FILE_TOO_LARGE',
      `Samples must be smaller than ${Math.round(env.VOCLONE_MAX_SAMPLE_BYTES / 1024 / 1024)} MB.`
    );
  }
  await assertStorageQuota(userId, input.buffer.length);

  // Hosted (M19b): no FFprobe/FFmpeg here — a generation node checks it.
  if (isHostedRuntime()) return addPendingVoiceSample(userId, voiceProfileId, existingCount, input, req);

  // Server-side inspection (extension + MIME + magic bytes + decode).
  const info = await inspectAudio(input.buffer, input.filename, input.mime);
  if (info.durationSeconds < env.VOCLONE_MIN_SAMPLE_SECONDS) {
    throw new ApiError(400, 'SAMPLE_TOO_SHORT', `Each sample must be at least ${env.VOCLONE_MIN_SAMPLE_SECONDS} seconds long.`);
  }
  if (info.durationSeconds > env.VOCLONE_MAX_SAMPLE_SECONDS) {
    throw new ApiError(
      400,
      'SAMPLE_TOO_LONG',
      `Each sample must be at most ${Math.round(env.VOCLONE_MAX_SAMPLE_SECONDS / 60)} minutes long.`
    );
  }

  // Normalize (44.1kHz mono PCM WAV) when FFmpeg is available.
  const { buffer: normalized, normalized: didNormalize } = await normalizeToWav(input.buffer);

  // Advisory quality analysis (duration, loudness, clipping) — stored on the
  // row so the voice page can show warnings later, and returned to the caller
  // for immediate display. Never blocks the upload.
  const quality = await analyzeReferenceQuality(input.buffer, input.filename, input.mime);

  const sha256 = createHash('sha256').update(input.buffer).digest('hex');
  const ext = AUDIO_EXT[info.format];
  const storageKey = `users/${userId}/voices/${voiceProfileId}/samples/${randomUUID()}${ext}`;
  const normalizedStorageKey = didNormalize
    ? `users/${userId}/voices/${voiceProfileId}/samples/${randomUUID()}.wav`
    : null;

  const storage = getStorage();
  await storage.put(storageKey, input.buffer, input.mime, { 'x-ai-generated': 'false' });
  if (normalizedStorageKey) await storage.put(normalizedStorageKey, normalized, 'audio/wav');

  const sample = await prisma.voiceSample.create({
    data: {
      voiceProfileId,
      originalFilename: sanitizeFilename(input.filename),
      mimeType: input.mime,
      format: info.format,
      storageKey,
      normalizedStorageKey,
      sizeBytes: input.buffer.length,
      durationSeconds: Math.round(info.durationSeconds * 100) / 100,
      sampleRate: info.sampleRate || null,
      channels: info.channels || null,
      sha256,
      qualityWarnings: quality.warnings.length > 0 ? JSON.stringify(quality.warnings) : null,
      meanVolumeDb: quality.meanVolumeDb,
      maxVolumeDb: quality.maxVolumeDb,
      status: 'ready',
    },
  });

  await prisma.voiceProfile.update({
    where: { id: voiceProfileId },
    data: { sampleCount: existingCount + 1, status: VOICE_STATUS.PROCESSING },
  });

  await addStorageUsage(userId, input.buffer.length + (didNormalize ? normalized.length : 0));

  // (Re)create the provider-side voice now that samples exist. Providers may
  // read the sample bytes through `readAudio` (preferring the normalized WAV)
  // and replace any previously created remote voice via existingProviderProfileId.
  try {
    await cloneProviderVoice(profile, userId);
  } catch (err) {
    // A NOT_FOUND here means the profile was deleted while the clone ran — do
    // not resurrect a soft-deleted row. updateMany + deletedAt guard covers
    // the same race for the ordinary failure path.
    if (err instanceof ApiError && err.code === 'NOT_FOUND') throw err;
    await prisma.voiceProfile.updateMany({
      where: { id: voiceProfileId, deletedAt: null },
      data: {
        status: VOICE_STATUS.FAILED,
        providerError: err instanceof Error ? err.message.slice(0, 300) : 'Provider error',
      },
    });
  }

  await audit({
    userId,
    action: 'voice_sample.upload',
    resourceType: 'voice_sample',
    resourceId: sample.id,
    req,
    metadata: {
      format: sample.format,
      durationSeconds: sample.durationSeconds,
      sha256: sha256.slice(0, 16),
      warnings: quality.warnings.length,
    },
  });

  return { sample, quality };
}

/**
 * Hosted upload (M19b): checks that need no FFmpeg happen now (format by
 * extension/MIME and magic bytes, plus the size, count and quota limits
 * above); the raw file waits under samples/pending/ as a `pending` sample
 * while a generation node runs the full inspection. The verdict arrives via
 * settleSampleValidation.
 */
async function addPendingVoiceSample(
  userId: string,
  voiceProfileId: string,
  existingCount: number,
  input: { filename: string; mime: string; buffer: Buffer },
  req?: Request
) {
  const format = detectFormat(input.filename, input.mime);
  if (!format) {
    throw new ApiError(400, 'UNSUPPORTED_FORMAT', 'Unsupported audio format. Allowed formats: WAV, MP3, M4A, WebM.');
  }
  if (input.buffer.length < 12) throw new ApiError(400, 'INVALID_AUDIO', 'File is too small to be valid audio.');
  if (!checkMagicBytes(input.buffer, format)) {
    throw new ApiError(400, 'INVALID_AUDIO', 'File contents do not match its declared audio format.');
  }

  const sha256 = createHash('sha256').update(input.buffer).digest('hex');
  const pendingKey = `users/${userId}/voices/${voiceProfileId}/samples/pending/${randomUUID()}${AUDIO_EXT[format]}`;
  await getStorage().put(pendingKey, input.buffer, input.mime, { 'x-ai-generated': 'false' });

  const sample = await prisma.voiceSample.create({
    data: {
      voiceProfileId,
      originalFilename: sanitizeFilename(input.filename),
      mimeType: input.mime,
      format,
      storageKey: pendingKey,
      normalizedStorageKey: null,
      sizeBytes: input.buffer.length,
      durationSeconds: 0,
      sha256,
      status: 'pending',
    },
  });
  await prisma.voiceProfile.update({
    where: { id: voiceProfileId },
    data: { sampleCount: existingCount + 1, status: VOICE_STATUS.PROCESSING },
  });
  await addStorageUsage(userId, input.buffer.length);

  const payload: SampleValidationPayload = {
    sampleId: sample.id,
    userId,
    voiceProfileId,
    pendingKey,
    mimeType: input.mime,
    filename: input.filename,
    minSeconds: env.VOCLONE_MIN_SAMPLE_SECONDS,
    maxSeconds: env.VOCLONE_MAX_SAMPLE_SECONDS,
  };
  await dispatchJob('sample_validation', payload, {
    idempotencyKey: `sample_validation:${sample.id}`,
    local: async () => settleSampleValidation(payload, await validateSampleForJob(payload)),
  });

  await audit({
    userId,
    action: 'voice_sample.upload',
    resourceType: 'voice_sample',
    resourceId: sample.id,
    req,
    metadata: { format, pending: true, sha256: sha256.slice(0, 16) },
  });

  return { sample, quality: null };
}

/**
 * Record a generation node's verdict on a pending upload (M19b). `ready`
 * swaps the normalized WAV in for the raw file; `rejected` — or a job that
 * could not run — deletes the raw file and keeps the sample, with the
 * reason, so the voice page can say why. A repeat for a sample that is no
 * longer pending changes nothing.
 */
export async function settleSampleValidation(
  payload: SampleValidationPayload,
  result: SampleVerdict | GenerationFailure
): Promise<void> {
  const storage = getStorage();
  const sample = await prisma.voiceSample.findFirst({
    where: { id: payload.sampleId, voiceProfileId: payload.voiceProfileId, deletedAt: null },
  });
  const normalizedKey = result.ok && result.verdict === 'ready' ? result.normalizedStorageKey : null;

  if (!sample || sample.status !== 'pending') {
    // Deleted while it was being checked, or already settled: whatever this
    // verdict stored is unused.
    if (normalizedKey && normalizedKey !== sample?.storageKey) await storage.delete(normalizedKey).catch(() => undefined);
    if (!sample) await storage.delete(payload.pendingKey).catch(() => undefined);
    return;
  }

  if (result.ok && result.verdict === 'ready') {
    if (normalizedKey) {
      await storage.delete(payload.pendingKey).catch(() => undefined);
      await removeStorageUsage(payload.userId, sample.sizeBytes);
      await addStorageUsage(payload.userId, result.normalizedSizeBytes);
    }
    await prisma.voiceSample.update({
      where: { id: sample.id },
      data: {
        status: 'ready',
        ...(normalizedKey
          ? {
              storageKey: normalizedKey,
              normalizedStorageKey: normalizedKey,
              format: 'wav',
              mimeType: 'audio/wav',
              sizeBytes: result.normalizedSizeBytes,
            }
          : {}),
        durationSeconds: Math.round(result.durationSeconds * 100) / 100,
        sampleRate: result.sampleRate,
        channels: result.channels,
        qualityWarnings: result.warnings.length > 0 ? JSON.stringify(result.warnings) : null,
        meanVolumeDb: result.meanVolumeDb,
        maxVolumeDb: result.maxVolumeDb,
      },
    });
    // No engine clone here — the hosted site cannot reach the engines. The
    // first generation registers the voice through its job (lazy
    // registration), so the zero-sample placeholder id from creation is
    // cleared rather than used.
    const profile = await prisma.voiceProfile.findUnique({ where: { id: payload.voiceProfileId } });
    await prisma.voiceProfile.updateMany({
      where: { id: payload.voiceProfileId, deletedAt: null },
      data: {
        status: VOICE_STATUS.READY,
        ...(profile?.providerStatus === 'pending' ? { providerProfileId: null, providerStatus: null } : {}),
      },
    });
    await audit({
      userId: payload.userId,
      action: 'voice_sample.validated',
      resourceType: 'voice_sample',
      resourceId: sample.id,
      metadata: { durationSeconds: result.durationSeconds, warnings: result.warnings.length },
    });
    return;
  }

  const reason = result.ok ? result.reason : result.message;
  await storage.delete(payload.pendingKey).catch(() => undefined);
  await removeStorageUsage(payload.userId, sample.sizeBytes);
  await prisma.voiceSample.update({
    where: { id: sample.id },
    // sizeBytes 0: the file is gone, so deleting the sample later frees nothing more.
    data: { status: 'rejected', sizeBytes: 0, qualityWarnings: JSON.stringify([reason]) },
  });
  const ready = await prisma.voiceSample.count({
    where: { voiceProfileId: payload.voiceProfileId, deletedAt: null, status: 'ready' },
  });
  const stillChecking = await prisma.voiceSample.count({
    where: { voiceProfileId: payload.voiceProfileId, deletedAt: null, status: 'pending' },
  });
  await prisma.voiceProfile.updateMany({
    where: { id: payload.voiceProfileId, deletedAt: null },
    data: { status: ready > 0 ? VOICE_STATUS.READY : stillChecking > 0 ? VOICE_STATUS.PROCESSING : VOICE_STATUS.PENDING },
  });
  await audit({
    userId: payload.userId,
    action: 'voice_sample.rejected',
    resourceType: 'voice_sample',
    resourceId: sample.id,
    metadata: { reason: reason.slice(0, 200) },
  });
}

export async function deleteVoiceSample(userId: string, voiceProfileId: string, sampleId: string, req?: Request) {
  const profile = await getOwnedVoiceProfile(userId, voiceProfileId);
  const sample = await prisma.voiceSample.findFirst({
    where: { id: sampleId, voiceProfileId: profile.id, deletedAt: null },
  });
  if (!sample) throw new ApiError(404, 'NOT_FOUND', 'Sample not found.');

  const storage = getStorage();
  await storage.delete(sample.storageKey).catch(() => undefined);
  if (sample.normalizedStorageKey) await storage.delete(sample.normalizedStorageKey).catch(() => undefined);

  await prisma.voiceSample.update({ where: { id: sampleId }, data: { deletedAt: new Date() } });
  const remaining = await prisma.voiceSample.count({ where: { voiceProfileId, deletedAt: null } });
  await prisma.voiceProfile.update({
    where: { id: voiceProfileId },
    data: { sampleCount: remaining, status: remaining === 0 ? VOICE_STATUS.PENDING : VOICE_STATUS.PROCESSING },
  });

  // Removing the last sample also removes the provider-side clone so no
  // orphaned remote voice survives an emptied profile.
  if (remaining === 0 && profile.providerProfileId) {
    try {
      await getProvider().deleteVoiceProfile(profile.providerProfileId);
    } catch {
      // best-effort provider cleanup
    }
    await prisma.voiceProfile.update({
      where: { id: voiceProfileId },
      data: { providerProfileId: null, providerStatus: null, status: VOICE_STATUS.PENDING },
    });
  }

  await removeStorageUsage(userId, sample.sizeBytes);

  await audit({
    userId,
    action: 'voice_sample.delete',
    resourceType: 'voice_sample',
    resourceId: sampleId,
    req,
  });
}

// ------------------------------------------------------------------ consent
export async function recordConsent(
  userId: string,
  voiceProfileId: string,
  input: { speakerName: string; authorizationType: string; declaration: string; agreed: boolean },
  req?: Request
) {
  const profile = await getOwnedVoiceProfile(userId, voiceProfileId);
  assertNotImpersonation(input.speakerName);

  const data = {
    userId,
    speakerName: input.speakerName,
    authorizationType: input.authorizationType,
    declaration: input.declaration,
    ipAddress: req ? getClientIp(req) : null,
    userAgent: req ? getUserAgent(req) : null,
  };

  const existing = await prisma.consentRecord.findUnique({ where: { voiceProfileId } });
  if (existing) {
    await prisma.consentRecord.update({ where: { voiceProfileId }, data });
  } else {
    await prisma.consentRecord.create({ data: { ...data, voiceProfileId } });
  }

  await prisma.voiceProfile.update({
    where: { id: voiceProfileId },
    data: {
      consentConfirmedAt: new Date(),
      authorizationType: input.authorizationType,
      speakerName: input.speakerName,
    },
  });

  await audit({
    userId,
    action: 'consent.record',
    resourceType: 'voice_profile',
    resourceId: voiceProfileId,
    req,
    metadata: { authorizationType: input.authorizationType, label: formatAudioTypeLabel(input.authorizationType) },
  });
}

// ------------------------------------------------------------------ deletion
/**
 * Permanently remove a voice profile: provider-side voice, stored audio files,
 * DB rows, and related generation audio. Generations that used this voice are
 * soft-deleted (they remain only as audit history, without playable audio).
 */
export async function deleteVoiceProfile(userId: string, id: string, req?: Request) {
  const profile = await getOwnedVoiceProfile(userId, id);
  const storage = getStorage();

  const samples = await prisma.voiceSample.findMany({ where: { voiceProfileId: id } });
  for (const s of samples) {
    await storage.delete(s.storageKey).catch(() => undefined);
    if (s.normalizedStorageKey) await storage.delete(s.normalizedStorageKey).catch(() => undefined);
  }
  // Soft-delete sample rows so they survive only as audit history.
  await prisma.voiceSample.updateMany({ where: { voiceProfileId: id }, data: { deletedAt: new Date() } });

  if (profile.providerProfileId) {
    try {
      await getProvider().deleteVoiceProfile(profile.providerProfileId);
    } catch (err) {
      // Provider-side cleanup is best-effort; the local record is still removed.
      void err;
    }
  }
  // Best-effort cleanup of any additional engine registrations (pocket etc.).
  const engineData = parseProviderData(profile.providerData);
  for (const [engine, entry] of Object.entries(engineData)) {
    if (engine === profile.providerName) continue; // legacy id already handled
    try {
      await getProviderForEngine(engine).deleteVoiceProfile(entry.providerProfileId);
    } catch (err) {
      void err;
    }
  }

  const generations = await prisma.speechGeneration.findMany({ where: { voiceProfileId: id, deletedAt: null } });
  for (const g of generations) {
    if (g.storageKey) await storage.delete(g.storageKey).catch(() => undefined);
  }
  await prisma.speechGeneration.updateMany({ where: { voiceProfileId: id }, data: { deletedAt: new Date() } });

  await prisma.voiceProfile.update({
    where: { id },
    data: { deletedAt: new Date(), status: VOICE_STATUS.PENDING, providerStatus: null },
  });

  const removedBytes =
    samples.reduce((sum, s) => sum + s.sizeBytes, 0) + generations.reduce((sum, g) => sum + g.sizeBytes, 0);
  await removeStorageUsage(userId, removedBytes);

  await audit({
    userId,
    action: 'voice_profile.delete',
    resourceType: 'voice_profile',
    resourceId: id,
    req,
    metadata: { provider: profile.providerName, samples: samples.length, generations: generations.length },
  });
}
