import 'server-only';
import { prisma } from './db';
import {
  DEFAULT_SYNTHESIS_CALIBRATION,
  MIN_CALIBRATION_SAMPLES,
  effectiveModelPasses,
  type SynthesisCalibration,
  type SynthesisQuality,
} from './synthesis-progress';

/**
 * Measured calibration for the estimated-time-remaining model.
 *
 * Historical: the query below still targets completed rows with providerName
 * 'f5tts' — the removed legacy engine recorded real provider wall time
 * (`SpeechGeneration.synthesisSeconds`) the same way current engines do. The
 * measurement therefore reflects historical F5-era rows; current local
 * engines use the built-in constant rates in synthesis-progress.ts. Kept so
 * historical measurements continue to surface instead of orphaning the
 * feature. This module converts the most recent
 * ones into a per-character-per-pass rate:
 *
 *   secondsPerCharPerPass = (synthesisSeconds - overhead) / (chars * passes)
 *
 * where `passes` is the tier's effective model passes (cfg-off tiers run one
 * transformer pass per diffusion step, the high tier two). The client-side
 * estimator can then predict `overhead + chars * passes * rate` from real
 * throughput instead of constants. The median of the recent samples is used
 * so a single outlier (machine load spike, queued job) doesn't skew the
 * estimate, and the result is cached briefly because every studio poll would
 * otherwise re-query.
 */

/** How many recent generations are considered (rolling window). Kept small
 * so the estimate tracks the current quality regime quickly — the tiers now
 * range from ~6s fast generations to minutes-long high ones, and pre-2026-08
 * rows were synthesized with cfg on (double the passes), so an older window
 * would keep quoting an outdated rate. The median of 3 stays robust to a
 * single outlier while converging within a couple of generations. */
const MAX_SAMPLES = 3;
/** Recompute at most once per 30s (the studio polls every ~4s). */
const CACHE_TTL_MS = 30_000;
/** Sanity band for a plausible rate (s/char/step). */
const MAX_SECONDS_PER_CHAR_PER_STEP = 5;

let cache: { at: number; value: SynthesisCalibration } | null = null;

/** Test seam: drop the cached value so the next read recomputes from the DB. */
export function resetSynthesisCalibrationCache(): void {
  cache = null;
}

export async function getSynthesisCalibration(): Promise<SynthesisCalibration> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.value;
  const value = await computeCalibration();
  cache = { at: now, value };
  return value;
}

async function computeCalibration(): Promise<SynthesisCalibration> {
  const rows = await prisma.speechGeneration.findMany({
    where: {
      providerName: 'f5tts',
      status: 'complete',
      textLength: { gt: 0 },
      synthesisSeconds: { not: null },
    },
    orderBy: { createdAt: 'desc' },
    take: MAX_SAMPLES,
    select: { textLength: true, quality: true, synthesisSeconds: true },
  });

  const samples: number[] = [];
  for (const row of rows) {
    // Use effective model passes (cfg-off tiers = 1 pass/step, the high tier
    // keeps guidance = 2 passes/step) so the rate is a per-pass cost that
    // the ETA model multiplies back out consistently.
    const passes = effectiveModelPasses((row.quality as SynthesisQuality) ?? 'balanced');
    const synthesis = (row.synthesisSeconds as number) - DEFAULT_SYNTHESIS_CALIBRATION.overheadSeconds;
    if (synthesis <= 0) continue;
    const rate = synthesis / (row.textLength * passes);
    if (rate <= 0 || rate >= MAX_SECONDS_PER_CHAR_PER_STEP) continue;
    samples.push(rate);
  }

  if (samples.length < MIN_CALIBRATION_SAMPLES) {
    return { ...DEFAULT_SYNTHESIS_CALIBRATION, samples: samples.length };
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return {
    overheadSeconds: DEFAULT_SYNTHESIS_CALIBRATION.overheadSeconds,
    secondsPerCharPerStep: median,
    measured: true,
    samples: samples.length,
  };
}
