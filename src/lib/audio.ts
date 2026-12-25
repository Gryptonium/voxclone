import 'server-only';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { env } from './env';
import { ApiError } from './errors';
import { ALLOWED_AUDIO } from './constants';

export type AudioFormat = 'wav' | 'mp3' | 'm4a' | 'webm';

// ================================================================= WAV writer
function infoListChunk(metadata: Record<string, string>): Buffer {
  const items: Buffer[] = [];
  for (const [key, value] of Object.entries(metadata)) {
    const id = Buffer.from(key.slice(0, 4).toUpperCase(), 'latin1');
    const data = Buffer.from(value, 'utf8');
    const pad = data.length % 2 === 1 ? 1 : 0;
    const item = Buffer.alloc(8 + data.length + pad);
    id.copy(item, 0);
    item.writeUInt32LE(data.length, 4);
    data.copy(item, 8);
    items.push(item);
  }
  const body = Buffer.concat([Buffer.from('INFO', 'latin1'), ...items]);
  const chunk = Buffer.alloc(8 + body.length);
  chunk.write('LIST', 0, 'latin1');
  chunk.writeUInt32LE(body.length, 4);
  body.copy(chunk, 8);
  return chunk;
}

/** Build a 16-bit PCM WAV file, optionally with RIFF INFO metadata. */
export function writeWavPcm(opts: {
  sampleRate: number;
  channels: number;
  pcm16: Buffer;
  metadata?: Record<string, string>;
}): Buffer {
  const { sampleRate, channels, pcm16, metadata } = opts;
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const fmtSize = 16;
  const list = metadata && Object.keys(metadata).length > 0 ? infoListChunk(metadata) : null;
  const dataSize = pcm16.length;
  const riffSize = 4 + (8 + fmtSize) + (list ? list.length : 0) + (8 + dataSize);
  const out = Buffer.alloc(8 + riffSize);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(riffSize, 4);
  out.write('WAVE', 8, 'latin1');
  let o = 12;
  out.write('fmt ', o, 'latin1'); o += 4;
  out.writeUInt32LE(fmtSize, o); o += 4;
  out.writeUInt16LE(1, o); o += 2; // PCM
  out.writeUInt16LE(channels, o); o += 2;
  out.writeUInt32LE(sampleRate, o); o += 4;
  out.writeUInt32LE(byteRate, o); o += 4;
  out.writeUInt16LE(blockAlign, o); o += 2;
  out.writeUInt16LE(bitsPerSample, o); o += 2;
  if (list) {
    list.copy(out, o);
    o += list.length;
  }
  out.write('data', o, 'latin1'); o += 4;
  out.writeUInt32LE(dataSize, o); o += 4;
  pcm16.copy(out, o);
  return out;
}

// ====================================================== mock speech synthesis
/**
 * Deterministic placeholder speech for the mock provider. Produces audible,
 * speech-like modulated tones (clearly synthetic) whose duration scales with
 * the input text. Never intended to sound like a real person.
 */
export function synthesizeSpeech(opts: {
  text: string;
  speed?: number;
  sampleRate?: number;
  includeDisclosure?: boolean;
}): { buffer: Buffer; durationSeconds: number } {
  const sampleRate = opts.sampleRate ?? 22050;
  const speed = Math.max(0.5, opts.speed ?? 1);
  const includeDisclosure = opts.includeDisclosure ?? true;

  const frames: number[] = [];
  const pushTone = (freq: number, seconds: number, volume: number) => {
    const n = Math.max(1, Math.round(seconds * sampleRate));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const env = Math.min(1, t * 4, (1 - t) * 4);
      frames.push(Math.sin(2 * Math.PI * freq * (i / sampleRate)) * volume * Math.max(0, env));
    }
  };
  const pushSilence = (seconds: number) => {
    const n = Math.max(0, Math.round(seconds * sampleRate));
    for (let i = 0; i < n; i++) frames.push(0);
  };
  const hash = (s: string) => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  };

  // Audible AI disclosure chime (two tones) at the very start.
  if (includeDisclosure) {
    pushTone(660, 0.16, 0.35);
    pushSilence(0.05);
    pushTone(880, 0.22, 0.35);
    pushSilence(0.12);
  }

  // Tiny formant-based speech synthesizer (the mock "voice"). Each syllable is
  // a periodic buzz source — glottal harmonics with a 1/k rolloff, shaped by
  // three formant resonances — so it reads as a robotic speaker rather than a
  // single low sine drone. Unmistakably synthetic, deterministic per input.
  const VOWEL_FORMANTS: [number, number, number][] = [
    [730, 1090, 2440], // aa (fath-er)
    [270, 2290, 3010], // ee (s-ee)
    [300, 870, 2240], // oo (t-oo)
    [530, 1840, 2480], // eh (b-e-d)
    [440, 1020, 2240], // ah (s-o-n)
    [390, 1990, 2550], // ih (b-i-t)
  ];
  const formantGain = (hz: number, f: [number, number, number]): number => {
    const bw = [110, 140, 180];
    let g = 0;
    for (let i = 0; i < 3; i++) {
      const d = hz - f[i];
      g += (bw[i] * bw[i]) / (d * d + bw[i] * bw[i]);
    }
    return Math.min(1, g);
  };

  const words = opts.text.trim().split(/\s+/).filter(Boolean);
  const syllableCounts = words.map((w) => Math.max(1, (w.match(/[aeiouy]+/gi) ?? []).length));
  const totalSyllables = syllableCounts.reduce((a, b) => a + b, 0) || 1;

  let syllable = 0;
  for (let wi = 0; wi < words.length; wi++) {
    const word = words[wi];
    for (let si = 0; si < syllableCounts[wi]; si++) {
      // Sentence-level intonation: a gentle downward drift with per-syllable
      // variation, so the voice "speaks" instead of humming one flat pitch.
      const progress = syllable / totalSyllables;
      const f0 = 132 - progress * 26 + ((hash(`${word}:${si}`) % 7) - 3) * 3;
      const vowel = VOWEL_FORMANTS[hash(`${word}:${si}`) % VOWEL_FORMANTS.length];
      const dur = (0.17 / speed) * (0.9 + hash(word) % 5 / 10);
      const n = Math.max(1, Math.round(dur * sampleRate));

      // One glottal period of harmonics shaped by the syllable's formants; the
      // cycle repeats seamlessly because f0 ≈ sampleRate / period.
      const period = Math.max(2, Math.round(sampleRate / f0));
      const weights: number[] = [];
      for (let k = 1; k <= 48; k++) {
        const hz = k * f0;
        if (hz > 4000) break;
        weights.push((1 / k) * formantGain(hz, vowel));
      }
      const cycle = new Float64Array(period);
      for (let i = 0; i < period; i++) {
        const theta = i / period;
        let v = 0;
        for (let k = 0; k < weights.length; k++) v += Math.sin(2 * Math.PI * (k + 1) * theta) * weights[k];
        cycle[i] = v;
      }
      // Normalize the cycle peak so worst-case harmonic alignment can never
      // clip — samples stay within [-1, 1] before the PCM clamp regardless of
      // the input text or chosen vowel.
      let peak = 0;
      for (let i = 0; i < period; i++) peak = Math.max(peak, Math.abs(cycle[i]));
      if (peak > 0) for (let i = 0; i < period; i++) cycle[i] /= peak;

      // Deterministic per-syllable noise burst (consonant-like onset fricative).
      let rng = (hash(`${word}:${si}`) || 1) >>> 0;
      const rand = () => {
        rng = (rng * 1664525 + 1013904223) >>> 0;
        return rng / 4294967296;
      };
      const onsetSamples = Math.min(n, Math.round(0.02 * sampleRate));

      for (let i = 0; i < n; i++) {
        const aT = i / n;
        const env = Math.max(0, Math.min(1, aT * 8, (1 - aT) * 10));
        let v = cycle[i % period] * env;
        if (i < onsetSamples) {
          v += (rand() * 2 - 1) * 0.16 * Math.max(0, 1 - i / onsetSamples) * env;
        }
        frames.push(v * 0.5);
      }
      pushSilence(0.012);
      syllable++;
    }
    pushSilence(0.05);
  }
  pushSilence(0.2);

  const pcm = Buffer.alloc(frames.length * 2);
  for (let i = 0; i < frames.length; i++) {
    const v = Math.max(-1, Math.min(1, frames[i] ?? 0));
    pcm.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const durationSeconds = frames.length / sampleRate;
  return {
    buffer: writeWavPcm({
      sampleRate,
      channels: 1,
      pcm16: pcm,
      metadata: {
        ISFT: 'VoxClone Studio 1.0 (mock provider)',
        ICMT: 'AI-generated synthetic speech',
      },
    }),
    durationSeconds,
  };
}

// ================================================================= WAV parser
export function parseWavInfo(buffer: Buffer): { durationSeconds: number; sampleRate: number; channels: number } {
  if (buffer.length < 12 || buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WAVE') {
    throw new ApiError(400, 'INVALID_AUDIO', 'Not a valid WAV file.');
  }
  let offset = 12;
  let fmt: { audioFormat: number; channels: number; sampleRate: number; byteRate: number } | null = null;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('latin1', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buffer.readUInt16LE(offset + 8),
        channels: buffer.readUInt16LE(offset + 10),
        sampleRate: buffer.readUInt32LE(offset + 12),
        byteRate: buffer.readUInt32LE(offset + 16),
      };
    } else if (id === 'data') {
      dataSize = size;
    }
    offset += 8 + size + (size % 2);
  }
  if (!fmt || dataSize === 0) throw new ApiError(400, 'INVALID_AUDIO', 'WAV file is missing required fmt/data chunks.');
  if (fmt.audioFormat !== 1 && fmt.audioFormat !== 0xfffe) {
    throw new ApiError(400, 'INVALID_AUDIO', 'Only uncompressed PCM WAV files are supported.');
  }
  return {
    durationSeconds: dataSize / fmt.byteRate,
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
  };
}

// ========================================================= format validation
export function detectFormat(filename: string, mime: string): AudioFormat | null {
  const lower = (filename || '').toLowerCase();
  // Browsers attach codec parameters (e.g. `audio/webm;codecs=opus` from the
  // MediaRecorder API); strip them so the base type matches ALLOWED_AUDIO.
  const normalizedMime = (mime || '').toLowerCase().split(';')[0].trim();
  const byExt = ALLOWED_AUDIO.find((a) => a.extensions.some((e) => lower.endsWith(e)));
  const byMime = ALLOWED_AUDIO.find((a) => a.mime.some((m) => m === normalizedMime));
  if (byExt && byMime) return byExt.format as AudioFormat; // both agree
  if (byExt && (!normalizedMime || normalizedMime === 'application/octet-stream' || normalizedMime === 'audio/*')) {
    return byExt.format as AudioFormat;
  }
  if (byMime && !byExt) return byMime.format as AudioFormat; // contents are still sniffed below
  return null;
}

/** Magic-byte sniffing — MIME headers alone never prove a file is safe. */
export function checkMagicBytes(buffer: Buffer, format: AudioFormat): boolean {
  switch (format) {
    case 'wav':
      return buffer.length >= 12 && buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WAVE';
    case 'mp3':
      return (
        (buffer.length >= 3 && buffer.toString('latin1', 0, 3) === 'ID3') ||
        (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
      );
    case 'm4a':
      return buffer.length >= 12 && buffer.toString('latin1', 4, 8) === 'ftyp';
    case 'webm':
      return buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
    default:
      return false;
  }
}

// ================================================================= ffmpeg/ffprobe
let resolvedFfmpeg: string | null | undefined;
let resolvedFfprobe: string | null | undefined;

// Native binaries resolve lazily, at first use: ffmpeg-static and
// @ffprobe-installer execute platform code at module load (require.resolve
// against the downloaded binary), which kills the Workers bundle, where
// eval and .node loading are banned. Importing these here — inside a
// function — keeps every route that only lists/queries data from ever
// evaluating them; on Workers resolution throws and callers already treat a
// null path as "FFmpeg not installed".
let nativeBins: { ffmpeg: string | null; ffprobe: string | null } | null = null;

function nativeBinaries(): { ffmpeg: string | null; ffprobe: string | null } {
  if (nativeBins) return nativeBins;
  let ffmpeg: string | null = null;
  let ffprobe: string | null = null;
  // Literal bare require() first: webpack keeps it lazy inside the function
  // body, and pkg's snapshot scanner detects it (the packaged exe relies on
  // that detection to ship ffmpeg-static). createRequire covers pure-ESM
  // runtimes (vitest); the catch covers Workers, where neither resolves.
  try {
    if (typeof require === 'function') {
      ffmpeg = (require('ffmpeg-static') as string | null) ?? null;
      ffprobe = ((require('@ffprobe-installer/ffprobe') as { path?: string }).path) ?? null;
    }
  } catch {
    // fall through to createRequire
  }
  if (ffmpeg === null && ffprobe === null) {
    try {
      const req = createRequire(import.meta.url);
      ffmpeg = (req('ffmpeg-static') as string | null) ?? null;
      ffprobe = ((req('@ffprobe-installer/ffprobe') as { path?: string }).path) ?? null;
    } catch {
      // Not installed, or a runtime that cannot load native binaries (Workers).
    }
  }
  nativeBins = { ffmpeg, ffprobe };
  return nativeBins;
}

export function ffmpegPath(): string | null {
  if (resolvedFfmpeg !== undefined) return resolvedFfmpeg;
  try {
    const candidate = env.VOCLONE_FFMPEG_PATH || nativeBinaries().ffmpeg || null;
    resolvedFfmpeg = candidate && existsSync(candidate) ? candidate : null;
  } catch {
    resolvedFfmpeg = null; // existsSync unavailable (Workers)
  }
  return resolvedFfmpeg;
}

export function ffprobePath(): string | null {
  if (resolvedFfprobe !== undefined) return resolvedFfprobe;
  try {
    const candidate = env.VOCLONE_FFPROBE_PATH || nativeBinaries().ffprobe || null;
    resolvedFfprobe = candidate && existsSync(candidate) ? candidate : null;
  } catch {
    resolvedFfprobe = null; // existsSync unavailable (Workers)
  }
  return resolvedFfprobe;
}

function run(cmd: string, args: string[], timeoutMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout: timeoutMs, maxBuffer: 128 * 1024 * 1024, windowsHide: true },
      (error, _stdout, stderr) => {
        if (error) {
          reject(new Error(`Command failed (${cmd}): ${String(stderr || error.message).slice(0, 300)}`));
        } else {
          resolve();
        }
      }
    );
  });
}

function runJson(cmd: string, args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) return reject(new Error(String(stderr || error.message).slice(0, 300)));
      try {
        resolve(JSON.parse(stdout));
      } catch (err) {
        reject(new Error(`Invalid JSON from ${cmd}`));
      }
    });
  });
}

async function tempFile(prefix: string, ext: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'voxclone-'));
  return join(dir, `${prefix}-${randomUUID()}${ext}`);
}

// ================================================================= inspection
export interface AudioInfo {
  format: AudioFormat;
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  codec?: string;
  inspectedBy: 'ffprobe' | 'wav-parser';
}

/**
 * Server-side audio inspection. Validates extension + MIME + magic bytes, then
 * decodes with ffprobe when available. WAV files can be validated with a
 * built-in parser when ffprobe is not installed (e.g. minimal test envs).
 */
export async function inspectAudio(buffer: Buffer, filename: string, mime: string): Promise<AudioInfo> {
  const format = detectFormat(filename, mime);
  if (!format) {
    throw new ApiError(400, 'UNSUPPORTED_FORMAT', 'Unsupported audio format. Allowed formats: WAV, MP3, M4A, WebM.');
  }
  if (buffer.length < 12) throw new ApiError(400, 'INVALID_AUDIO', 'File is too small to be valid audio.');
  if (!checkMagicBytes(buffer, format)) {
    throw new ApiError(400, 'INVALID_AUDIO', 'File contents do not match its declared audio format.');
  }

  if (format === 'wav') {
    try {
      const info = parseWavInfo(buffer);
      return { format, ...info, inspectedBy: 'wav-parser' };
    } catch (err) {
      if (err instanceof ApiError) throw err;
    }
  }

  const probe = ffprobePath();
  if (!probe) {
    throw new ApiError(
      400,
      'INVALID_AUDIO',
      'This format needs FFprobe to validate. Install FFmpeg on the server, or upload an uncompressed WAV file.'
    );
  }

  const input = await tempFile('inspect', '.bin');
  try {
    await writeFile(input, buffer);
    const parsed = (await runJson(probe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', input])) as {
      streams?: Array<{ codec_type?: string; codec_name?: string; duration?: string; sample_rate?: string; channels?: number }>;
      format?: { duration?: string };
    };
    const stream = (parsed.streams ?? []).find((s) => s.codec_type === 'audio');
    const duration = stream?.duration ? Number(stream.duration) : parsed.format?.duration ? Number(parsed.format.duration) : NaN;
    if (!stream || !Number.isFinite(duration) || duration <= 0) {
      throw new ApiError(400, 'INVALID_AUDIO', 'Could not read a valid audio stream from the uploaded file.');
    }
    return {
      format,
      durationSeconds: duration,
      sampleRate: stream.sample_rate ? Number(stream.sample_rate) : 0,
      channels: stream.channels ? Number(stream.channels) : 1,
      codec: stream.codec_name,
      inspectedBy: 'ffprobe',
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(400, 'INVALID_AUDIO', 'The uploaded file could not be decoded as audio.');
  } finally {
    await rm(input, { force: true });
  }
}

// ================================================= reference quality check
/**
 * Advisory quality report for a reference (voice sample) recording. Detects
 * the problems that are measurable without ML: duration (insufficient or
 * excessive speech), very low volume, and clipping. Background noise and
 * multiple-speaker overlap are deliberately NOT claimed — they need a model,
 * and a wrong "noisy" verdict would damage good samples.
 */
export interface ReferenceQualityReport {
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
  /** Human-readable, non-blocking warnings (empty when the sample looks fine). */
  warnings: string[];
}

/**
 * Analyze an uploaded sample for cloning-readiness. Never throws on the
 * analysis itself: if the levels can't be measured (no FFmpeg), it reports
 * the duration-based checks only. Callers decide whether warnings block.
 */
export async function analyzeReferenceQuality(
  buffer: Buffer,
  filename: string,
  mime: string
): Promise<ReferenceQualityReport> {
  const report: ReferenceQualityReport = { meanVolumeDb: null, maxVolumeDb: null, warnings: [] };

  let durationSeconds = 0;
  try {
    durationSeconds = (await inspectAudio(buffer, filename, mime)).durationSeconds;
  } catch {
    // Already validated upstream; skip rather than fail the upload analysis.
  }
  if (durationSeconds > 0 && durationSeconds < 8) {
    report.warnings.push('Very short: under 8 seconds of speech rarely clones well — 10–60 seconds of clean speech is recommended.');
  } else if (durationSeconds > 120) {
    report.warnings.push('Long clip: the model uses only the first ~15 seconds as the reference — a shorter, clean sample works better.');
  }

  const ffmpeg = ffmpegPath();
  if (!ffmpeg) return report;

  const input = await tempFile('vol', '.bin');
  try {
    await writeFile(input, buffer);
    const { stderr } = await execFileAsync(ffmpeg, ['-hide_banner', '-i', input, '-af', 'volumedetect', '-f', 'null', '-']);
    const meanMatch = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
    const maxMatch = stderr.match(/max_volume:\s*([-\d.]+)\s*dB/);
    const mean = meanMatch ? Number(meanMatch[1]) : null;
    const max = maxMatch ? Number(maxMatch[1]) : null;
    report.meanVolumeDb = mean;
    report.maxVolumeDb = max;
    if (mean !== null && mean < -30) {
      report.warnings.push(`Very quiet recording (mean ≈ ${mean.toFixed(1)} dB) — the clone may sound muffled; try a louder, closer recording.`);
    }
    if (max !== null && max > -0.5) {
      report.warnings.push('Clipping detected (peaks near full scale) — this can add distortion; re-record with more headroom.');
    }
  } catch {
    // Levels unavailable — keep the duration-based warnings only.
  } finally {
    await rm(input, { force: true });
  }
  return report;
}

function execFileAsync(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).slice(0, 300)));
      else resolve({ stdout, stderr });
    });
  });
}

// ================================================================ normalize
/** Normalize any accepted sample to 44.1kHz mono 16-bit PCM WAV via FFmpeg. */
export async function normalizeToWav(buffer: Buffer): Promise<{ buffer: Buffer; normalized: boolean }> {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) return { buffer, normalized: false };
  const input = await tempFile('in', '.bin');
  const output = await tempFile('out', '.wav');
  try {
    await writeFile(input, buffer);
    await run(ffmpeg, ['-y', '-i', input, '-ar', '44100', '-ac', '1', '-sample_fmt', 's16', '-acodec', 'pcm_s16le', output]);
    return { buffer: await readFile(output), normalized: true };
  } catch {
    // Keep the original when normalization fails; it was already validated.
    return { buffer, normalized: false };
  } finally {
    await rm(input, { force: true });
    await rm(output, { force: true });
  }
}

/**
 * Prepend the audible AI-disclosure chime to generated audio.
 * Returns null when FFmpeg is unavailable or the mix fails, so callers can
 * fall back to metadata-only disclosure.
 */
export async function prependDisclosure(
  input: Buffer,
  inputExt: 'mp3' | 'wav'
): Promise<{ buffer: Buffer; format: 'mp3' | 'wav' } | null> {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) return null;
  const chime = synthesizeSpeech({ text: '', includeDisclosure: true }).buffer;
  const inA = await tempFile('chime', '.wav');
  const inB = await tempFile('speech', inputExt === 'mp3' ? '.mp3' : '.wav');
  const out = await tempFile('out', inputExt === 'mp3' ? '.mp3' : '.wav');
  const filter =
    '[0:a]aresample=44100,aformat=channel_layouts=stereo[a0];' +
    '[1:a]aformat=sample_rates=44100:channel_layouts=stereo[a1];' +
    '[a0][a1]concat=n=2:v=0:a=1';
  // -map_metadata 1 keeps the *speech* file's AI-disclosure tags. Without it,
  // ffmpeg copies metadata from the first input (the chime WAV), which would
  // clobber the ID3 comment/ISFT tags written by the provider's transcode.
  const args =
    inputExt === 'mp3'
      ? ['-y', '-i', inA, '-i', inB, '-filter_complex', filter, '-map_metadata', '1', '-codec:a', 'libmp3lame', '-q:a', '4', out]
      : ['-y', '-i', inA, '-i', inB, '-filter_complex', filter, '-map_metadata', '1', '-acodec', 'pcm_s16le', out];
  try {
    await writeFile(inA, chime);
    await writeFile(inB, input);
    await run(ffmpeg, args);
    return { buffer: await readFile(out), format: inputExt };
  } catch {
    return null;
  } finally {
    await rm(inA, { force: true });
    await rm(inB, { force: true });
    await rm(out, { force: true });
  }
}

/**
 * Shift pitch of a WAV file by `semitones` (±12) while preserving duration.
 * Post-processing only — current engines have no native pitch control.
 *
 * Chain: asetrate changes the sample rate (raising/lowering pitch), aresample
 * restores the original rate, and atempo reverses the speed change so the
 * duration stays identical. Returns null when FFmpeg is unavailable or the
 * conversion fails, so callers can fall back to the unshifted audio.
 */
export async function shiftPitch(wav: Buffer, semitones: number): Promise<Buffer | null> {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) return null;
  const factor = Math.pow(2, semitones / 12);
  let rate: number;
  try {
    rate = parseWavInfo(wav).sampleRate;
  } catch {
    return null;
  }
  const newRate = Math.round(rate * factor);
  const atempo = 1 / factor;
  const input = await tempFile('in', '.wav');
  const output = await tempFile('out', '.wav');
  const args = [
    '-y',
    '-i',
    input,
    '-af',
    `asetrate=${newRate},aresample=${rate},atempo=${atempo.toFixed(6)}`,
    '-acodec',
    'pcm_s16le',
    output,
  ];
  try {
    await writeFile(input, wav);
    await run(ffmpeg, args);
    return await readFile(output);
  } catch {
    return null;
  } finally {
    await rm(input, { force: true });
    await rm(output, { force: true });
  }
}

/** Convert generated WAV audio to MP3 with AI-disclosure ID3 metadata. */
export async function convertToMp3(buffer: Buffer, metadata: Record<string, string>): Promise<Buffer> {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) throw new ApiError(502, 'PROVIDER_ERROR', 'MP3 output requires FFmpeg, which is not installed on this server.');
  const input = await tempFile('in', '.wav');
  const output = await tempFile('out', '.mp3');
  const args = ['-y', '-i', input, '-codec:a', 'libmp3lame', '-b:a', '192k', '-id3v2_version', '3'];
  for (const [key, value] of Object.entries(metadata)) args.push('-metadata', `${key}=${value}`);
  args.push(output);
  try {
    await writeFile(input, buffer);
    await run(ffmpeg, args);
    return await readFile(output);
  } finally {
    await rm(input, { force: true });
    await rm(output, { force: true });
  }
}
