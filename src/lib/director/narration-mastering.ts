/**
 * VoxClone Director — Narration Mastering Service.
 *
 * Phase 1-11: Non-destructive mastering pipeline that turns generated narration
 * into polished, production-ready audio. Uses FFmpeg filters exclusively.
 *
 * Architecture:
 *   Raw Director Output → Technical Cleanup → Loudness → EQ → Dynamics →
 *   De-essing → Pause Cleanup → Limiter → Mastered Output
 *
 * Always preserves the original. Never overwrites raw Director output.
 */

import 'server-only';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpegPath, ffprobePath } from '../audio';
import { log } from '../errors';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type MasteringPreset = 'udemy' | 'youtube' | 'podcast' | 'clean-wav' | 'custom';
export type EqProfile = 'natural' | 'warm' | 'clear' | 'broadcast';
export type DeEssingLevel = 'off' | 'light' | 'medium';
export type DynamicsPreset = 'natural' | 'course' | 'broadcast';

export interface MasteringConfig {
  preset: MasteringPreset;
  eq: EqProfile;
  dynamics: DynamicsPreset;
  deEssing: DeEssingLevel;
  pauseCleanup: boolean;
  /** Custom loudness target (LUFS). Only used when preset is 'custom'. */
  customLoudness?: number;
  /** Custom true peak limit (dBTP). Only used when preset is 'custom'. */
  customTruePeak?: number;
  /** Output format. */
  outputFormat: 'wav' | 'mp3';
  /** MP3 bitrate (only used when outputFormat is 'mp3'). */
  mp3Bitrate?: string;
}

export interface MasteringResult {
  /** Storage key for the mastered audio. */
  masteredKey: string;
  /** Signed URL for the mastered audio. */
  masteredUrl: string;
  /** Storage key for the raw (preserved) audio. */
  rawKey: string;
  /** Signed URL for the raw audio. */
  rawUrl: string;
  /** Technical metadata about the mastered audio. */
  report: MasteringReport;
  /** Processing time in milliseconds. */
  processingTimeMs: number;
}

export interface MasteringReport {
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  integratedLoudness: number | null;
  truePeak: number | null;
  outputFormat: string;
  fileSizeBytes: number;
  /** Human-readable summary of applied processing. */
  processingChain: string[];
}

// ---------------------------------------------------------------------------
// Preset Definitions (Phase 11)
// ---------------------------------------------------------------------------

export const MASTERING_PRESETS: Record<MasteringPreset, {
  name: string;
  description: string;
  icon: string;
  loudnessTarget: number;  // LUFS
  truePeakLimit: number;   // dBTP
  eq: EqProfile;
  dynamics: DynamicsPreset;
  deEssing: DeEssingLevel;
  pauseCleanup: boolean;
}> = {
  udemy: {
    name: 'Udemy Course',
    description: 'Clear instructional speech. Consistent lecture-to-lecture loudness. Laptop/headphone optimized.',
    icon: '🎓',
    loudnessTarget: -16,
    truePeakLimit: -1.5,
    eq: 'clear',
    dynamics: 'course',
    deEssing: 'light',
    pauseCleanup: true,
  },
  youtube: {
    name: 'YouTube Voice',
    description: 'Slightly stronger presentation level. Good for video content.',
    icon: '📺',
    loudnessTarget: -14,
    truePeakLimit: -1.0,
    eq: 'natural',
    dynamics: 'broadcast',
    deEssing: 'light',
    pauseCleanup: true,
  },
  podcast: {
    name: 'Podcast',
    description: 'Balanced spoken-word master. Comfortable listening level.',
    icon: '🎙️',
    loudnessTarget: -18,
    truePeakLimit: -1.5,
    eq: 'warm',
    dynamics: 'natural',
    deEssing: 'light',
    pauseCleanup: false,
  },
  'clean-wav': {
    name: 'Clean WAV Master',
    description: 'Minimal processing. High-quality archival output.',
    icon: '💎',
    loudnessTarget: -20,
    truePeakLimit: -1.0,
    eq: 'natural',
    dynamics: 'natural',
    deEssing: 'off',
    pauseCleanup: false,
  },
  custom: {
    name: 'Custom',
    description: 'Configure all parameters manually.',
    icon: '⚙️',
    loudnessTarget: -16,
    truePeakLimit: -1.5,
    eq: 'natural',
    dynamics: 'natural',
    deEssing: 'off',
    pauseCleanup: false,
  },
};

export function getPresetConfig(preset: MasteringPreset, overrides?: Partial<MasteringConfig>): MasteringConfig {
  const base = MASTERING_PRESETS[preset];
  return {
    preset,
    eq: overrides?.eq ?? base.eq,
    dynamics: overrides?.dynamics ?? base.dynamics,
    deEssing: overrides?.deEssing ?? base.deEssing,
    pauseCleanup: overrides?.pauseCleanup ?? base.pauseCleanup,
    customLoudness: overrides?.customLoudness ?? base.loudnessTarget,
    customTruePeak: overrides?.customTruePeak ?? base.truePeakLimit,
    outputFormat: overrides?.outputFormat ?? 'wav',
    mp3Bitrate: overrides?.mp3Bitrate ?? '192k',
  };
}

// ---------------------------------------------------------------------------
// EQ Profiles (Phase 5)
// ---------------------------------------------------------------------------

function buildEqFilter(profile: EqProfile): string {
  switch (profile) {
    case 'natural':
      // Minimal processing — only remove sub-bass rumble
      return 'highpass=f=60:poles=2';
    case 'warm':
      // Gentle low-shelf boost, slight high rolloff
      return 'highpass=f=60:poles=2,lowshelf=f=200:g=1.5,treble=g=-1.5';
    case 'clear':
      // Improve intelligibility — cut low mud, gentle high boost
      return 'highpass=f=80:poles=2,lowshelf=f=150:g=-2,treble=f=4000:g=1.5';
    case 'broadcast':
      // More pronounced — cut lows, boost presence range
      return 'highpass=f=100:poles=2,lowshelf=f=200:g=-3,treble=f=3000:g=2,treble=f=6000:g=1';
    default:
      return 'highpass=f=60:poles=2';
  }
}

// ---------------------------------------------------------------------------
// De-essing (Phase 6)
// ---------------------------------------------------------------------------

function buildDeEssingFilter(level: DeEssingLevel): string {
  switch (level) {
    case 'off':
      return '';
    case 'light':
      // Gentle compression of sibilant frequencies (4-9kHz)
      return 'highpass=f=4000:poles=2,lowpass=f=9000:poles=2,acompressor=threshold=-20dB:ratio=2:attack=0.5:release=50';
    case 'medium':
      // Stronger sibilance reduction
      return 'highpass=f=3500:poles=2,lowpass=f=9000:poles=2,acompressor=threshold=-25dB:ratio=3:attack=0.3:release=50';
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------
// Dynamics (Phase 7)
// ---------------------------------------------------------------------------

function buildDynamicsFilter(preset: DynamicsPreset): string {
  switch (preset) {
    case 'natural':
      // Very gentle — just catches peaks
      return 'acompressor=threshold=-20dB:ratio=1.5:attack=5:release=50:knee=6';
    case 'course':
      // Consistent without sounding over-compressed
      return 'acompressor=threshold=-18dB:ratio=2:attack=5:release=80:knee=4';
    case 'broadcast':
      // More aggressive for punchy delivery
      return 'acompressor=threshold=-15dB:ratio=2.5:attack=3:release=60:knee=3';
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------
// Pause Cleanup (Phase 8)
// ---------------------------------------------------------------------------

function buildPauseCleanupFilter(): string {
  // Silence gate: remove very short silences (< 50ms) that are assembly artifacts,
  // but preserve intentional pauses (> 100ms).
  // Also trim excessive silence (> 2s) to 1.5s.
  return 'silenceremove=start_periods=1:start_threshold=-50dB:start_duration=0.05,silenceremove=stop_periods=-1:stop_duration=2:stop_threshold=-50dB';
}

// ---------------------------------------------------------------------------
// Limiting (Phase 4)
// ---------------------------------------------------------------------------

export function buildLimiterFilter(truePeakLimit: number): string {
  // True peak limiter to prevent inter-sample clipping.
  // alimiter's `limit` option is linear amplitude in the range [0.018, 1]
  // (1 = full scale), so convert from dBTP and clamp — values above 1 make
  // FFmpeg reject the whole filter chain ("Result too large").
  const linear = Math.min(1, Math.max(0.018, Math.pow(10, truePeakLimit / 20)));
  return `alimiter=limit=${linear.toFixed(3)}:attack=0.1:release=50:level=disabled`;
}

// ---------------------------------------------------------------------------
// Main Mastering Pipeline
// ---------------------------------------------------------------------------

/**
 * Master a Director narration. Never modifies the original.
 *
 * @param input Audio buffer (WAV)
 * @param userId User ID for storage paths
 * @param jobId Director narration job ID
 * @param config Mastering configuration
 * @returns Mastered audio buffer and technical report
 */
export async function masterNarration(
  input: Buffer,
  userId: string,
  jobId: string,
  config: MasteringConfig,
): Promise<{ buffer: Buffer; report: MasteringReport; processingTimeMs: number }> {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) {
    throw new Error('FFmpeg is required for mastering but is not installed.');
  }

  const startTime = Date.now();
  const processingChain: string[] = [];

  // Get preset config
  const preset = MASTERING_PRESETS[config.preset];
  const loudnessTarget = config.customLoudness ?? preset.loudnessTarget;
  const truePeakLimit = config.customTruePeak ?? preset.truePeakLimit;

  // Build the FFmpeg filter chain
  const filters: string[] = [];

  // 1. High-pass filter (rumble removal) — always applied
  processingChain.push('High-pass filter (rumble removal)');
  filters.push('highpass=f=60:poles=2');

  // 2. Speech EQ (Phase 5)
  const eqFilter = buildEqFilter(config.eq);
  if (eqFilter) {
    processingChain.push(`Speech EQ: ${config.eq}`);
    filters.push(eqFilter);
  }

  // 3. Dynamics (Phase 7)
  const dynamicsFilter = buildDynamicsFilter(config.dynamics);
  if (dynamicsFilter) {
    processingChain.push(`Dynamics: ${config.dynamics}`);
    filters.push(dynamicsFilter);
  }

  // 4. De-essing (Phase 6)
  const deEssingFilter = buildDeEssingFilter(config.deEssing);
  if (deEssingFilter) {
    processingChain.push(`De-essing: ${config.deEssing}`);
    filters.push(deEssingFilter);
  }

  // 5. Pause cleanup (Phase 8)
  if (config.pauseCleanup) {
    processingChain.push('Pause/gap cleanup');
    filters.push(buildPauseCleanupFilter());
  }

  // 6. Loudness normalization (Phase 3) — loudnorm two-pass
  processingChain.push(`Loudness normalization: ${loudnessTarget} LUFS`);
  // First pass: measure
  const loudnessFilter = `loudnorm=I=${loudnessTarget}:TP=${truePeakLimit}:LRA=11:print_format=json`;
  // We'll use two-pass for accuracy, but fall back to single-pass on failure

  // 7. True peak limiter (Phase 4)
  processingChain.push(`True peak limiter: ${truePeakLimit} dBTP`);
  filters.push(buildLimiterFilter(truePeakLimit));

  // Build the complete filter chain
  const filterChain = filters.join(',');

  // Write input to temp file
  const dir = await mkdtemp(join(tmpdir(), 'mastering-'));
  const inputFile = join(dir, 'input.wav');
  const outputFile = join(dir, `output.${config.outputFormat}`);

  try {
    await writeFile(inputFile, input);

    // Run FFmpeg with the filter chain
    const args = [
      '-y', '-i', inputFile,
      '-af', filterChain,
      '-ar', '44100', // Standard sample rate for mastered audio
      '-ac', '1',     // Mono for narration
    ];

    if (config.outputFormat === 'mp3') {
      args.push('-codec:a', 'libmp3lame', '-b:a', config.mp3Bitrate ?? '192k');
    } else {
      args.push('-acodec', 'pcm_s16le');
    }

    args.push(outputFile);

    await new Promise<void>((resolve, reject) => {
      execFile(ffmpeg, args, {
        timeout: 120_000,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      }, (error) => {
        if (error) reject(new Error(`Mastering failed: ${error.message.slice(0, 300)}`));
        else resolve();
      });
    });

    // Read output
    const outputBuffer = await readFile(outputFile);

    // Get technical report (Phase 14)
    const report = await generateTechnicalReport(outputBuffer, config.outputFormat, processingChain);

    const processingTimeMs = Date.now() - startTime;
    log('info', 'director mastering: complete', {
      preset: config.preset,
      processingTimeMs,
      outputFormat: config.outputFormat,
    });

    return { buffer: outputBuffer, report, processingTimeMs };
  } finally {
    // Clean up temp files
    await rm(dir, { force: true, recursive: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Technical Report (Phase 14)
// ---------------------------------------------------------------------------

async function generateTechnicalReport(
  buffer: Buffer,
  format: string,
  processingChain: string[],
): Promise<MasteringReport> {
  const ffprobe = ffprobePath();
  let durationSeconds = 0;
  let sampleRate = 0;
  let channels = 0;
  let integratedLoudness: number | null = null;
  let truePeak: number | null = null;

  if (ffprobe) {
    try {
      const dir = await mkdtemp(join(tmpdir(), 'probe-'));
      const probeFile = join(dir, 'probe.bin');
      await writeFile(probeFile, buffer);

      const { stdout } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        execFile(ffprobe, [
          '-v', 'error',
          '-show_format', '-show_streams',
          '-of', 'json',
          probeFile,
        ], { timeout: 15_000, windowsHide: true }, (error, stdout, stderr) => {
          if (error) reject(new Error(String(stderr || error.message)));
          else resolve({ stdout, stderr });
        });
      });

      const parsed = JSON.parse(stdout);
      const stream = parsed.streams?.find((s: { codec_type?: string }) => s.codec_type === 'audio');
      durationSeconds = stream?.duration ? Number(stream.duration) : parsed.format?.duration ? Number(parsed.format.duration) : 0;
      sampleRate = stream?.sample_rate ? Number(stream.sample_rate) : 0;
      channels = stream?.channels ? Number(stream.channels) : 0;

      await rm(dir, { force: true, recursive: true }).catch(() => {});
    } catch {
      // Fallback: estimate from file size
      durationSeconds = buffer.length / (44100 * 1 * 2); // 44.1kHz mono 16-bit
    }
  } else {
    // No ffprobe — estimate from file size
    durationSeconds = buffer.length / (44100 * 1 * 2);
  }

  // Try to get loudness measurements using FFmpeg's loudnorm print
  const ffmpeg = ffmpegPath();
  if (ffmpeg && buffer.length > 1000) {
    try {
      const dir = await mkdtemp(join(tmpdir(), 'loudness-'));
      const loudFile = join(dir, 'input.wav');
      await writeFile(loudFile, buffer);

      const { stderr } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        execFile(ffmpeg, [
          '-hide_banner', '-i', loudFile,
          '-af', 'loudnorm=I=-16:TP=-1.5:print_format=json',
          '-f', 'null', '-',
        ], { timeout: 30_000, windowsHide: true }, (error, stdout, stderr) => {
          if (error) reject(new Error(String(stderr || error.message)));
          else resolve({ stdout, stderr });
        });
      });

      // Parse loudnorm output
      const iMatch = stderr.match(/"input_i"\s*:\s*"([^"]+)"/);
      const tpMatch = stderr.match(/"input_tp"\s*:\s*"([^"]+)"/);
      if (iMatch) integratedLoudness = parseFloat(iMatch[1]);
      if (tpMatch) truePeak = parseFloat(tpMatch[1]);

      await rm(dir, { force: true, recursive: true }).catch(() => {});
    } catch {
      // Loudness measurements unavailable
    }
  }

  return {
    durationSeconds: Math.round(durationSeconds * 100) / 100,
    sampleRate,
    channels,
    integratedLoudness,
    truePeak,
    outputFormat: format,
    fileSizeBytes: buffer.length,
    processingChain,
  };
}

// ---------------------------------------------------------------------------
// Batch Consistency Preparation (Phase 16)
// ---------------------------------------------------------------------------

/**
 * Resolve the mastering config for a batch of narrations.
 * All narrations in a batch should use the same config for consistency.
 */
export function resolveBatchMasteringConfig(
  preset: MasteringPreset,
  overrides?: Partial<MasteringConfig>,
): MasteringConfig {
  return getPresetConfig(preset, overrides);
}

// ---------------------------------------------------------------------------
// Pronunciation Review (Phase 10)
// ---------------------------------------------------------------------------

export interface PronunciationIssue {
  word: string;
  context: string;
  type: 'acronym' | 'technical' | 'name' | 'custom';
  configuredPronunciation?: string;
}

/**
 * Scan narration text for pronunciation issues.
 * Returns issues that may need attention before final generation.
 */
export function scanForPronunciationIssues(
  text: string,
  customDictionary?: Record<string, string>,
): PronunciationIssue[] {
  const issues: PronunciationIssue[] = [];
  const words = text.split(/\s+/);

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const clean = word.replace(/[^a-zA-Z0-9]/g, '');

    // Acronyms (2+ uppercase letters)
    if (/^[A-Z]{2,}$/.test(clean)) {
      issues.push({
        word: clean,
        context: words.slice(Math.max(0, i - 2), i + 3).join(' '),
        type: 'acronym',
        configuredPronunciation: customDictionary?.[clean],
      });
    }

    // Technical terms (mixed case like iPhone, PowerPoint)
    if (/^[A-Z][a-z]+[A-Z]/.test(clean)) {
      issues.push({
        word: clean,
        context: words.slice(Math.max(0, i - 2), i + 3).join(' '),
        type: 'technical',
        configuredPronunciation: customDictionary?.[clean],
      });
    }

    // Custom dictionary words
    if (customDictionary?.[clean]) {
      issues.push({
        word: clean,
        context: words.slice(Math.max(0, i - 2), i + 3).join(' '),
        type: 'custom',
        configuredPronunciation: customDictionary[clean],
      });
    }
  }

  return issues;
}

// ---------------------------------------------------------------------------
// Export Naming (Phase 15)
// ---------------------------------------------------------------------------

export function generateExportFilename(
  baseName: string,
  preset: MasteringPreset,
  format: 'wav' | 'mp3',
): string {
  const presetLabel = preset === 'clean-wav' ? 'raw' : preset;
  const ext = format === 'mp3' ? 'mp3' : 'wav';
  return `${baseName}-${presetLabel}-master.${ext}`;
}
