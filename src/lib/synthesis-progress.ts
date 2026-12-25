/**
 * Estimated synthesis progress.
 *
 * The voice engine runs on CPU and reports no in-flight progress — synthesis
 * is a single blocking request. The UI shows an honest *estimate* based on
 * text length and measured throughput (Pocket TTS: model loads lazily on the
 * first synthesis; later generations are fast).
 */

/**
 * Quality tiers for text-to-speech synthesis. `quality` is passed through to
 * providers: on diffusion-step engines it maps to the number of steps (NFE) —
 * fewer steps mean a proportionally shorter generation at a slightly
 * rougher timbre. Engines without a quality control ignore it.
 *
 * The low tiers pair fewer steps with cfg_strength=0 (each step costs one
 * model pass, not two) so they are roughly 10x faster than the old 12-step
 * cfg-on default on CPU:
 *   fast     2 steps, cfg off  (~12x vs the previous default)
 *   balanced 4 steps, cfg off  (~6x)
 *   high     8 steps, cfg on   (quality tier, ~3x)
 */
export type SynthesisQuality = 'fast' | 'balanced' | 'high';

/** Diffusion steps per quality tier for step-based local synthesis. */
export const NFE_BY_QUALITY: Record<SynthesisQuality, number> = {
  fast: 2,
  balanced: 4,
  high: 8,
};

/**
 * Effective model passes per quality tier. The low tiers (fast/balanced)
 * default to cfg_strength=0 — one transformer pass per diffusion step — while
 * the high tier keeps guidance (two passes per step). The calibration and the
 * ETA model both use *passes* (not steps) so a cfg-off tier isn't estimated
 * at double its real cost.
 */
export function effectiveModelPasses(quality: SynthesisQuality): number {
  return NFE_BY_QUALITY[quality] * (quality === 'high' ? 2 : 1);
}

/** Human-readable labels for the quality tiers. */
export const QUALITY_LABELS: Record<SynthesisQuality, string> = {
  fast: 'Fastest',
  balanced: 'Balanced',
  high: 'High quality',
};

/** Seconds of fixed overhead for a *warm* local model (per-request reference
 * processing, queueing, storage write). Not model warm-up: with the model
 * already loaded a fast generation completes in ~2-8s, so a large overhead
 * would swallow the whole job in the calibration math below (a job faster
 * than the overhead constant would be discarded as "negative synthesis"). */
const LOCAL_OVERHEAD_SECONDS = 2;
/** Seconds per character of synthesis on a local CPU model at NFE=16 (the
 * calibration baseline; the per-character rate scales linearly with the
 * tier's diffusion steps below). Conservative-but-plausible for the current
 * low-step regime: ~0.19 s/char/pass over-estimates an idle warm machine
 * (~0.04) and under-estimates a contended one (~0.4-0.8). The live
 * calibration measures real jobs and replaces this after the first
 * generation. */
const LOCAL_SECONDS_PER_CHAR = 3;
/** The NFE the per-character rate above was calibrated at. */
const LOCAL_BASE_NFE = 16;

/**
 * Calibration of the local synthesis time model:
 *   expected = overheadSeconds + chars * nfe * secondsPerCharPerStep
 * `measured` is false when this is the built-in fallback (no real
 * generations measured yet); the server fills it from recent completed local
 * jobs (see src/lib/synthesis-calibration.ts) and the API surfaces it so the
 * client pages can estimate from real throughput instead of constants.
 */
export interface SynthesisCalibration {
  overheadSeconds: number;
  secondsPerCharPerStep: number;
  /** Whether the rate comes from real measurements (vs the fallback). */
  measured: boolean;
  /** Number of completed generations the calibration is based on. */
  samples: number;
}

export const DEFAULT_SYNTHESIS_CALIBRATION: SynthesisCalibration = {
  overheadSeconds: LOCAL_OVERHEAD_SECONDS,
  secondsPerCharPerStep: LOCAL_SECONDS_PER_CHAR / LOCAL_BASE_NFE,
  measured: false,
  samples: 0,
};

/** Fewest measured generations before the calibration is trusted. Mirrors
 * the server-side module src/lib/synthesis-calibration.ts. */
export const MIN_CALIBRATION_SAMPLES = 2;

/**
 * Human-readable measured throughput, e.g. "~0.35 s/char/step, from 4
 * generations". Returns null when the calibration isn't measurement-based,
 * so callers can hide the detail entirely.
 */
export function formatCalibrationSummary(calibration?: SynthesisCalibration | null): string | null {
  if (!calibration?.measured) return null;
  const rate = calibration.secondsPerCharPerStep;
  const rateText = rate >= 1 ? rate.toFixed(1) : rate.toFixed(2);
  const noun = calibration.samples === 1 ? 'generation' : 'generations';
  return `~${rateText} s/char/step, from ${calibration.samples} ${noun}`;
}

/** Hosted providers are much faster; keep the same shape for a smooth UI. */
const HOSTED_OVERHEAD_SECONDS = 4;
const HOSTED_SECONDS_PER_CHAR = 0.25;

// 'f5tts' is retained deliberately: historical generation rows carry that
// providerName and must keep the local ETA curve.
const LOCAL_PROVIDERS = new Set(['f5tts', 'selfhosted', 'pocket']);
const HOSTED_PROVIDERS = new Set(['elevenlabs']);
// Legacy identifiers kept only so historical generation rows keep rendering
// their ETA curve; no code path can generate with these providers anymore.
const HISTORICAL_LOCAL_PROVIDERS = new Set(['chatterbox']);

export interface SynthesisProgressEstimate {
  /** 0..1 estimated completion (never reaches 1 while still processing). */
  progress: number;
  /** Estimated seconds remaining (>= 0). */
  etaSeconds: number;
  /** Whether this is a guess (local providers) vs. near-instant (hosted). */
  estimated: boolean;
  /** True when the estimate used real measured throughput (local providers). */
  calibrated: boolean;
}

export function estimateSynthesisProgress(opts: {
  /** Seconds since the generation was created. */
  elapsedSeconds: number;
  /** Length of the text being synthesized (characters). */
  textLength: number;
  /** Provider id (e.g. 'pocket', 'elevenlabs', 'mock'). */
  providerName?: string | null;
  /** Quality tier chosen for this generation (defaults to 'balanced'). Only
   * affects the local curve: fewer diffusion steps shorten the estimate. */
  quality?: SynthesisQuality;
  /** Measured calibration from the server (see SynthesisCalibration). When
   * absent, the built-in conservative defaults are used. Only affects the
   * local curve. */
  calibration?: SynthesisCalibration;
}): SynthesisProgressEstimate {
  const { elapsedSeconds, textLength, providerName, quality = 'balanced', calibration } = opts;
  // When in doubt (unknown provider), assume the slow local curve: a bar that
  // races ahead and claims ~95% for a slow job is worse than one that lags.
  const isLocal = providerName
    ? LOCAL_PROVIDERS.has(providerName) || !HOSTED_PROVIDERS.has(providerName)
    : true;
  // Legacy chatterbox rows were generated by a faster CPU engine than the
  // generic curve; keep their historical ETA shape without making it a
  // reachable provider today.
  const isFastLocal = providerName ? HISTORICAL_LOCAL_PROVIDERS.has(providerName) : false;

  const overhead = isLocal
    ? (calibration?.overheadSeconds ?? LOCAL_OVERHEAD_SECONDS)
    : HOSTED_OVERHEAD_SECONDS;
  // Diffusion cost scales linearly with the number of steps, so the
  // per-character rate is secondsPerCharPerStep * nfe. The calibration is
  // measured from real completed jobs; the fallback is the conservative
  // constant (14 s/char at NFE=16).
  // Legacy fast-local rows keep their historical rate; current generation is
  // Pocket and uses the measured calibration when available.
  const secondsPerCharPerStep = isFastLocal
    ? 0.3 // historical chatterbox-era rate
    : (calibration?.secondsPerCharPerStep ?? LOCAL_SECONDS_PER_CHAR / LOCAL_BASE_NFE);
  const perChar = isLocal
    ? isFastLocal ? secondsPerCharPerStep : secondsPerCharPerStep * effectiveModelPasses(quality)
    : HOSTED_SECONDS_PER_CHAR;
  // Hosted providers that we don't recognize fall back to a middle estimate.
  const total = overhead + Math.max(1, textLength) * perChar;

  const raw = elapsedSeconds / total;
  // Never claim completion while the job is still processing.
  const progress = Math.max(0, Math.min(raw, 0.95));
  const etaSeconds = Math.max(0, Math.round(total - elapsedSeconds));

  return {
    progress,
    etaSeconds,
    estimated: isLocal || !HOSTED_PROVIDERS.has(providerName ?? ''),
    calibrated: isLocal && Boolean(calibration?.measured),
  };
}

/**
 * Convenience wrapper for a stored generation row: derives elapsed time from
 * `createdAt` and delegates to estimateSynthesisProgress. Shared by the
 * studio, history and dashboard pages so the estimation model can't drift
 * between them.
 */
export function estimateGenerationProgress(opts: {
  /** ISO timestamp when the generation row was created. */
  createdAt: string;
  /** Length of the text being synthesized (characters). */
  textLength: number;
  /** Provider id (e.g. 'pocket', 'elevenlabs', 'mock'). */
  providerName?: string | null;
  /** Quality tier of the generation (defaults to 'balanced'). */
  quality?: SynthesisQuality;
  /** Measured calibration from the server (see SynthesisCalibration). */
  calibration?: SynthesisCalibration;
  /** Overridable clock for tests. */
  nowMs?: number;
}): SynthesisProgressEstimate {
  const now = opts.nowMs ?? Date.now();
  const elapsed = (now - new Date(opts.createdAt).getTime()) / 1000;
  return estimateSynthesisProgress({
    elapsedSeconds: Math.max(0, elapsed),
    textLength: opts.textLength,
    providerName: opts.providerName,
    quality: opts.quality,
    calibration: opts.calibration,
  });
}
