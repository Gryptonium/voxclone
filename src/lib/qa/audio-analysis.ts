/**
 * VoxClone Quality Lab — Audio Analysis
 *
 * Server-side technical audio analysis using FFmpeg/FFprobe.
 * Produces AudioMetrics and detects silence, clipping, duration anomalies.
 */

import 'server-only';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpegPath, ffprobePath, parseWavInfo } from '../audio';
import { createHash } from 'node:crypto';
import type { AudioMetrics, QAIssue, QASeverity, QASettings } from './types';

// ---------------------------------------------------------------------------
// Silence threshold (in dB)
// ---------------------------------------------------------------------------

/** Samples below this dB level are considered silence. */
const SILENCE_THRESHOLD_DB = -45;
/** Minimum silence duration to report (seconds). */
const MIN_SILENCE_REPORT_SECONDS = 1.0;
/** Leading/trailing silence considered excessive (seconds). */
const EXCESSIVE_LEADING_SILENCE = 2.0;
const EXCESSIVE_TRAILING_SILENCE = 3.0;
/** Clipping threshold — samples above this fraction of max are flagged. */
const CLIPPING_THRESHOLD = 0.99;
/** Minimum fraction of near-max samples to flag clipping. */
const CLIPPING_MIN_FRACTION = 0.001;
/** Maximum silence ratio for a "silence dominant" flag. */
const SILENCE_DOMINANT_RATIO = 0.85;

// ---------------------------------------------------------------------------
// Strictness multipliers
// ---------------------------------------------------------------------------

const STRICTNESS_MULTIPLIERS: Record<string, { silence: number; clipping: number; duration: number }> = {
  relaxed: { silence: 1.5, clipping: 1.5, duration: 1.5 },
  normal: { silence: 1.0, clipping: 1.0, duration: 1.0 },
  strict: { silence: 0.7, clipping: 0.7, duration: 0.7 },
};

// ---------------------------------------------------------------------------
// Temp file helper
// ---------------------------------------------------------------------------

async function tempFile(prefix: string, ext: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'qa-'));
  return join(dir, `${prefix}-${randomUUID()}${ext}`);
}

// ---------------------------------------------------------------------------
// Audio hash for caching
// ---------------------------------------------------------------------------

export function audioHash(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// FFmpeg command runner
// ---------------------------------------------------------------------------

function runFfprobe(args: string[]): Promise<string> {
  const probe = ffprobePath();
  if (!probe) throw new Error('FFprobe not available');
  return new Promise((resolve, reject) => {
    execFile(probe, args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).slice(0, 300)));
      else resolve(stdout);
    });
  });
}

function runFfmpeg(args: string[], timeoutMs = 60_000): Promise<{ stdout: string; stderr: string }> {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) throw new Error('FFmpeg not available');
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).slice(0, 300)));
      else resolve({ stdout, stderr });
    });
  });
}

// ---------------------------------------------------------------------------
// Core metrics extraction
// ---------------------------------------------------------------------------

/**
 * Extract audio metrics from a WAV buffer using FFprobe + FFmpeg.
 * Falls back to WAV header parsing when FFprobe is unavailable.
 */
export async function extractAudioMetrics(buffer: Buffer): Promise<AudioMetrics> {
  const file = await tempFile('qa', '.wav');
  try {
    await writeFile(file, buffer);

    // Try FFprobe for detailed info
    let durationSeconds = 0;
    let sampleRate = 24000;
    let channels = 1;

    try {
      const probeOutput = await runFfprobe(['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]);
      const parsed = JSON.parse(probeOutput);
      const stream = parsed.streams?.find((s: { codec_type?: string }) => s.codec_type === 'audio');
      durationSeconds = stream?.duration ? Number(stream.duration) : parsed.format?.duration ? Number(parsed.format.duration) : 0;
      sampleRate = stream?.sample_rate ? Number(stream.sample_rate) : 24000;
      channels = stream?.channels ? Number(stream.channels) : 1;
    } catch {
      // Fall back to WAV header parser
      try {
        const info = parseWavInfo(buffer);
        durationSeconds = info.durationSeconds;
        sampleRate = info.sampleRate;
        channels = info.channels;
      } catch {
        // Last resort: estimate from file size
        durationSeconds = buffer.length / (sampleRate * channels * 2);
      }
    }

    // Use FFmpeg volumedetect for loudness and clipping
    let peakAmplitude = 0;
    let loudnessDb: number | null = null;
    let clipping = false;
    let clippedSampleCount = 0;

    try {
      const { stderr } = await runFfmpeg(['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-']);
      const meanMatch = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
      const maxMatch = stderr.match(/max_volume:\s*([-\d.]+)\s*dB/);
      if (meanMatch) loudnessDb = Number(meanMatch[1]);
      if (maxMatch) {
        const maxDb = Number(maxMatch[1]);
        // Convert dB to amplitude: peak = 10^(dB/20)
        peakAmplitude = Math.pow(10, maxDb / 20);
        clipping = maxDb > -0.5;
      }
    } catch {
      // volumedetect unavailable — estimate from PCM samples
      peakAmplitude = estimatePeakFromBuffer(buffer);
    }

    // Silence analysis using silencedetect
    let silenceRatio = 0;
    let leadingSilenceSeconds = 0;
    let trailingSilenceSeconds = 0;

    try {
      const { stderr } = await runFfmpeg([
        '-hide_banner', '-i', file,
        '-af', `silencedetect=noise=${SILENCE_THRESHOLD_DB}dB:d=0.5`,
        '-f', 'null', '-',
      ]);

      const silences = parseSilenceDetect(stderr, durationSeconds);
      silenceRatio = computeSilenceRatio(silences, durationSeconds);

      // Leading silence: first silence period starts at 0
      if (silences.length > 0 && silences[0].start < 0.1) {
        leadingSilenceSeconds = silences[0].duration;
      }

      // Trailing silence: last silence period ends near the end
      if (silences.length > 0) {
        const last = silences[silences.length - 1];
        if (last.end > durationSeconds - 0.5) {
          trailingSilenceSeconds = last.duration;
        }
      }
    } catch {
      // silencedetect unavailable
    }

    // Clipping detection: count samples near maximum
    try {
      clippedSampleCount = await detectClippedSamples(file);
    } catch {
      // If we can't count, use the volumedetect result
      clippedSampleCount = clipping ? 100 : 0;
    }

    return {
      durationSeconds: Math.round(durationSeconds * 100) / 100,
      sampleRate,
      channels,
      peakAmplitude: Math.round(peakAmplitude * 10000) / 10000,
      loudnessDb,
      silenceRatio: Math.round(silenceRatio * 1000) / 1000,
      leadingSilenceSeconds: Math.round(leadingSilenceSeconds * 1000) / 1000,
      trailingSilenceSeconds: Math.round(trailingSilenceSeconds * 1000) / 1000,
      clipping,
      clippedSampleCount,
      fileSizeBytes: buffer.length,
    };
  } finally {
    await rm(file, { force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Silence detection parsing
// ---------------------------------------------------------------------------

interface SilencePeriod {
  start: number;
  end: number;
  duration: number;
}

function parseSilenceDetect(stderr: string, totalDuration: number): SilencePeriod[] {
  const silences: SilencePeriod[] = [];
  const regex = /silence_start:\s*([\d.]+)[\s\S]*?silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g;
  let match;
  while ((match = regex.exec(stderr)) !== null) {
    silences.push({
      start: Number(match[1]),
      end: Number(match[2]),
      duration: Number(match[3]),
    });
  }
  return silences;
}

function computeSilenceRatio(silences: SilencePeriod[], totalDuration: number): number {
  if (totalDuration <= 0) return 0;
  let totalSilence = 0;
  for (const s of silences) {
    totalSilence += s.duration;
  }
  return Math.min(1, totalSilence / totalDuration);
}

// ---------------------------------------------------------------------------
// Clipping detection
// ---------------------------------------------------------------------------

async function detectClippedSamples(file: string): Promise<number> {
  // Use astats to count samples near digital maximum
  try {
    const { stderr } = await runFfmpeg([
      '-hide_banner', '-i', file,
      '-af', 'astats=metadata=1:reset=0',
      '-f', 'null', '-',
    ]);

    // Look for "Number of samples with peak level" in astats output
    // Also check Peak level dB
    const peakDbMatch = stderr.match(/Peak level dB:\s*([-\d.]+)/);
    if (peakDbMatch) {
      const peakDb = Number(peakDbMatch[1]);
      if (peakDb > -0.5) {
        // Estimate: if peak is near 0 dB, likely has some clipping
        return Math.round(Math.pow(10, peakDb / 20) * 1000);
      }
    }
    return 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Estimate peak from raw buffer (no FFmpeg fallback)
// ---------------------------------------------------------------------------

function estimatePeakFromBuffer(buffer: Buffer): number {
  if (buffer.length < 44) return 0;
  // Check if it's a WAV file
  if (buffer.toString('latin1', 0, 4) !== 'RIFF') return 0;

  // Find data chunk
  let offset = 12;
  let sampleRate = 24000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataSize = 0;
  let dataOffset = 0;

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('latin1', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      sampleRate = buffer.readUInt32LE(offset + 12);
      channels = buffer.readUInt16LE(offset + 10);
      bitsPerSample = buffer.readUInt16LE(offset + 14);
    } else if (id === 'data') {
      dataSize = size;
      dataOffset = offset + 8;
    }
    offset += 8 + size + (size % 2);
  }

  if (dataSize === 0 || dataOffset === 0) return 0;

  let peak = 0;
  const bytesPerSample = bitsPerSample / 8;
  const maxSamples = Math.min(dataSize / bytesPerSample, 100000);

  for (let i = 0; i < maxSamples; i++) {
    const pos = dataOffset + i * bytesPerSample;
    if (pos + bytesPerSample > buffer.length) break;
    let sample: number;
    if (bitsPerSample === 16) {
      sample = Math.abs(buffer.readInt16LE(pos)) / 32768;
    } else if (bitsPerSample === 8) {
      sample = Math.abs(buffer.readUInt8(pos) - 128) / 128;
    } else {
      continue;
    }
    if (sample > peak) peak = sample;
  }
  return peak;
}

// ---------------------------------------------------------------------------
// Duration anomaly detection
// ---------------------------------------------------------------------------

/**
 * Estimate expected duration from text length.
 * Rough heuristic: ~150 words per minute for normal speech.
 */
export function expectedDurationRange(wordCount: number): { min: number; max: number } {
  // Words per minute range: 120 (slow) to 180 (fast)
  const wordsPerMinuteSlow = 120;
  const wordsPerMinuteFast = 180;
  const minSeconds = (wordCount / wordsPerMinuteFast) * 60;
  const maxSeconds = (wordCount / wordsPerMinuteSlow) * 60;
  return { min: minSeconds * 0.5, max: maxSeconds * 2.0 };
}

// ---------------------------------------------------------------------------
// Generation speed anomaly detection
// ---------------------------------------------------------------------------

/**
 * Check if generation speed was anomalous.
 * Normal: 30s audio generated in 10-120s.
 * Anomalous: 30s audio took > 600s (> 20x realtime).
 */
export function isGenerationSpeedAnomalous(
  audioDurationSeconds: number,
  generationDurationMs: number,
): { anomalous: boolean; ratio: number } {
  if (audioDurationSeconds <= 0 || generationDurationMs <= 0) {
    return { anomalous: false, ratio: 0 };
  }
  const ratio = generationDurationMs / (audioDurationSeconds * 1000);
  return { anomalous: ratio > 20, ratio: Math.round(ratio * 10) / 10 };
}

// ---------------------------------------------------------------------------
// Main QA issue detector
// ---------------------------------------------------------------------------

/**
 * Run fast QA analysis on an audio buffer and return metrics + issues.
 */
export async function analyzeAudio(
  buffer: Buffer,
  expectedScript: string | null,
  settings: QASettings,
): Promise<{ metrics: AudioMetrics; issues: QAIssue[] }> {
  const metrics = await extractAudioMetrics(buffer);
  const issues: QAIssue[] = [];
  const strictness = STRICTNESS_MULTIPLIERS[settings.strictness] ?? STRICTNESS_MULTIPLIERS.normal;

  // --- Empty / invalid audio ---
  if (buffer.length < 100) {
    issues.push({
      type: 'empty-audio',
      severity: 'critical',
      message: 'Audio file is empty or too small to contain speech.',
      confidence: 1.0,
    });
    return { metrics, issues };
  }

  if (metrics.durationSeconds < 0.1) {
    issues.push({
      type: 'empty-audio',
      severity: 'critical',
      message: `Audio is extremely short (${metrics.durationSeconds}s). Likely contains no speech.`,
      confidence: 0.95,
      details: { durationSeconds: metrics.durationSeconds },
    });
    return { metrics, issues };
  }

  // --- Clipping detection ---
  if (settings.checkClipping) {
    if (metrics.clipping) {
      const severity: QASeverity = metrics.clippedSampleCount > 100 ? 'critical' : 'warning';
      issues.push({
        type: 'clipping',
        severity,
        message: `Possible clipping detected. Peak level at ${(metrics.peakAmplitude * 100).toFixed(1)}% of maximum.`,
        confidence: 0.85,
        details: {
          peakAmplitude: metrics.peakAmplitude,
          clippedSampleCount: metrics.clippedSampleCount,
        },
      });
    }
  }

  // --- Silence analysis ---
  if (settings.checkSilence) {
    // Dominant silence
    if (metrics.silenceRatio > SILENCE_DOMINANT_RATIO * strictness.silence) {
      issues.push({
        type: 'silence-dominant',
        severity: 'critical',
        message: `Audio is mostly silent (${(metrics.silenceRatio * 100).toFixed(0)}% silence). Generated speech may be missing or inaudible.`,
        confidence: 0.9,
        details: { silenceRatio: metrics.silenceRatio },
      });
    }

    // Leading silence
    if (metrics.leadingSilenceSeconds > EXCESSIVE_LEADING_SILENCE * strictness.silence) {
      issues.push({
        type: 'leading-silence',
        severity: 'warning',
        message: `Excessive leading silence (${metrics.leadingSilenceSeconds.toFixed(1)}s) before speech begins.`,
        confidence: 0.8,
        startTime: 0,
        endTime: metrics.leadingSilenceSeconds,
        details: { leadingSilenceSeconds: metrics.leadingSilenceSeconds },
      });
    }

    // Trailing silence
    if (metrics.trailingSilenceSeconds > EXCESSIVE_TRAILING_SILENCE * strictness.silence) {
      issues.push({
        type: 'trailing-silence',
        severity: 'warning',
        message: `Excessive trailing silence (${metrics.trailingSilenceSeconds.toFixed(1)}s) after speech ends.`,
        confidence: 0.8,
        startTime: metrics.durationSeconds - metrics.trailingSilenceSeconds,
        endTime: metrics.durationSeconds,
        details: { trailingSilenceSeconds: metrics.trailingSilenceSeconds },
      });
    }
  }

  // --- Duration anomaly ---
  if (expectedScript) {
    const wordCount = expectedScript.trim().split(/\s+/).filter(Boolean).length;
    if (wordCount > 0) {
      const { min, max } = expectedDurationRange(wordCount);
      if (metrics.durationSeconds < min * strictness.duration) {
        issues.push({
          type: 'duration-anomaly',
          severity: 'warning',
          message: `Audio duration (${metrics.durationSeconds.toFixed(1)}s) is shorter than expected for a ${wordCount}-word script. Possible truncation.`,
          confidence: 0.7,
          details: { expectedMin: min, expectedMax: max, actual: metrics.durationSeconds, wordCount },
        });
      } else if (metrics.durationSeconds > max * strictness.duration) {
        issues.push({
          type: 'duration-anomaly',
          severity: 'info',
          message: `Audio duration (${metrics.durationSeconds.toFixed(1)}s) is longer than typical for a ${wordCount}-word script.`,
          confidence: 0.5,
          details: { expectedMin: min, expectedMax: max, actual: metrics.durationSeconds, wordCount },
        });
      }
    }
  }

  // --- Loudness consistency check (info level) ---
  if (metrics.loudnessDb !== null && metrics.loudnessDb < -35) {
    issues.push({
      type: 'loudness-inconsistency',
      severity: 'info',
      message: `Audio is unusually quiet (mean ${metrics.loudnessDb.toFixed(1)} dB). May need mastering adjustment.`,
      confidence: 0.6,
      details: { loudnessDb: metrics.loudnessDb },
    });
  }

  return { metrics, issues };
}

// ---------------------------------------------------------------------------
// Issue classification
// ---------------------------------------------------------------------------

/**
 * Classify overall QA status from issues list.
 */
export function classifyQAStatus(issues: QAIssue[]): { status: 'pass' | 'review' | 'failed'; score: number } {
  if (issues.length === 0) return { status: 'pass', score: 100 };

  const hasCritical = issues.some((i) => i.severity === 'critical');
  const hasWarning = issues.some((i) => i.severity === 'warning');

  if (hasCritical) {
    return { status: 'review', score: Math.max(20, 100 - issues.length * 20) };
  }
  if (hasWarning) {
    return { status: 'review', score: Math.max(50, 100 - issues.length * 10) };
  }
  return { status: 'pass', score: Math.max(70, 100 - issues.length * 5) };
}
