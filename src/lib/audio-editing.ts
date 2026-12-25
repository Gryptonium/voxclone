/**
 * Client-side audio editing engine.
 *
 * All operations are pure and immutable: they take an `AudioClip` and return a
 * new one, so undo/redo is a simple pointer swap. `AudioClip` is a plain
 * structure (sample rate + per-channel Float32Arrays) rather than a Web Audio
 * `AudioBuffer` so the engine is unit-testable in Node and the UI converts at
 * the boundary (decode → clip for editing, clip → buffer for playback, clip →
 * WAV for export/save).
 *
 * Regions are given in seconds and converted to sample indices internally.
 * Operations never modify the input clip.
 */

export interface AudioClip {
  sampleRate: number;
  /** One array per channel; all share `length` frames. */
  channels: Float32Array[];
  /** Number of frames (samples) per channel. */
  length: number;
}

// ================================================================ primitives
export function clipDuration(clip: AudioClip): number {
  return clip.length / clip.sampleRate;
}

export function copyClip(clip: AudioClip): AudioClip {
  return {
    sampleRate: clip.sampleRate,
    length: clip.length,
    channels: clip.channels.map((c) => c.slice()),
  };
}

/** Convert a Web Audio AudioBuffer into an editable clip (copies the data). */
export function toClip(buffer: { sampleRate: number; length: number; numberOfChannels: number; getChannelData(c: number): Float32Array }): AudioClip {
  const channels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c).slice());
  return { sampleRate: buffer.sampleRate, length: buffer.length, channels };
}

/** Build a Web Audio AudioBuffer (for playback) from an editable clip. */
export function toAudioBuffer(clip: AudioClip, ctx: { createBuffer(channels: number, length: number, sampleRate: number): { copyToChannel(data: Float32Array, channel: number): void } }): unknown {
  const buffer = ctx.createBuffer(clip.channels.length, clip.length, clip.sampleRate);
  clip.channels.forEach((c, i) => buffer.copyToChannel(c, i));
  return buffer;
}

function sampleRange(clip: AudioClip, startSec: number, endSec: number): { start: number; end: number } {
  const a = Math.max(0, Math.min(clip.length, Math.round(startSec * clip.sampleRate)));
  const b = Math.max(0, Math.min(clip.length, Math.round(endSec * clip.sampleRate)));
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

function withChannels(clip: AudioClip, map: (channel: Float32Array) => Float32Array): AudioClip {
  return { sampleRate: clip.sampleRate, length: clip.length, channels: clip.channels.map(map) };
}

// ================================================================ operations
/** Keep only the region [startSec, endSec). */
export function trimClip(clip: AudioClip, startSec: number, endSec: number): AudioClip {
  const { start, end } = sampleRange(clip, startSec, endSec);
  const length = Math.max(0, end - start);
  const channels = clip.channels.map((c) => c.subarray(start, start + length).slice());
  return { sampleRate: clip.sampleRate, length, channels };
}

/** Remove the region [startSec, endSec), splicing the remaining audio together. */
export function deleteRegion(clip: AudioClip, startSec: number, endSec: number): AudioClip {
  const { start, end } = sampleRange(clip, startSec, endSec);
  if (end <= start) return copyClip(clip);
  const length = clip.length - (end - start);
  const channels = clip.channels.map((c) => {
    const out = new Float32Array(length);
    out.set(c.subarray(0, start), 0);
    out.set(c.subarray(end), start);
    return out;
  });
  return { sampleRate: clip.sampleRate, length, channels };
}

/** Zero out the region [startSec, endSec). */
export function silenceRegion(clip: AudioClip, startSec: number, endSec: number): AudioClip {
  const { start, end } = sampleRange(clip, startSec, endSec);
  if (end <= start) return copyClip(clip);
  return withChannels(clip, (c) => {
    const out = c.slice();
    out.fill(0, start, end);
    return out;
  });
}

/** Play the region [startSec, endSec) backwards (in place within a copy). */
export function reverseRegion(clip: AudioClip, startSec: number, endSec: number): AudioClip {
  const { start, end } = sampleRange(clip, startSec, endSec);
  if (end - start < 2) return copyClip(clip);
  return withChannels(clip, (c) => {
    const out = c.slice();
    const seg = out.subarray(start, end);
    for (let i = 0, j = seg.length - 1; i < j; i++, j--) {
      const t = seg[i]!;
      seg[i] = seg[j]!;
      seg[j] = t;
    }
    return out;
  });
}

export type FadeKind = 'in' | 'out';

/**
 * Apply an equal-power cosine fade across the region: fade-in ramps 0 → 1,
 * fade-out ramps 1 → 0 (cosine so pairs sum to full power). When the region
 * is the whole clip this is a standard clip fade.
 */
export function fadeRegion(clip: AudioClip, startSec: number, endSec: number, kind: FadeKind): AudioClip {
  const { start, end } = sampleRange(clip, startSec, endSec);
  const n = end - start;
  if (n < 2) return copyClip(clip);
  return withChannels(clip, (c) => {
    const out = c.slice();
    for (let i = 0; i < n; i++) {
      const p = i / (n - 1);
      const gain = kind === 'in' ? Math.sin((p * Math.PI) / 2) : Math.cos((p * Math.PI) / 2);
      out[start + i] = out[start + i]! * gain;
    }
    return out;
  });
}

/** Multiply the whole clip by a linear gain factor, clamped to [-1, 1]. */
export function amplifyClip(clip: AudioClip, factor: number): AudioClip {
  if (factor === 1) return copyClip(clip);
  return withChannels(clip, (c) => {
    const out = new Float32Array(c.length);
    for (let i = 0; i < c.length; i++) {
      const v = c[i]! * factor;
      out[i] = v > 1 ? 1 : v < -1 ? -1 : v;
    }
    return out;
  });
}

/** Peak-normalize so the loudest sample reaches `targetPeak` (default 0.95). */
export function normalizeClip(clip: AudioClip, targetPeak = 0.95): AudioClip {
  let peak = 0;
  for (const c of clip.channels) {
    for (let i = 0; i < c.length; i++) {
      const v = Math.abs(c[i]!);
      if (v > peak) peak = v;
    }
  }
  if (peak < 1e-9) return copyClip(clip);
  return amplifyClip(clip, targetPeak / peak);
}

/**
 * Change speed by resampling with linear interpolation. Like Audacity's
 * "Change Speed", the pitch shifts with the speed. factor > 1 is faster
 * (shorter); factor < 1 is slower (longer). Clamped to 0.25×–4×.
 */
export function speedClip(clip: AudioClip, factor: number): AudioClip {
  const f = Math.max(0.25, Math.min(4, factor));
  if (Math.abs(f - 1) < 1e-6) return copyClip(clip);
  const length = Math.max(1, Math.round(clip.length / f));
  const channels = clip.channels.map((c) => {
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const pos = i * f;
      const i0 = Math.min(c.length - 1, Math.floor(pos));
      const i1 = Math.min(c.length - 1, i0 + 1);
      const frac = pos - i0;
      out[i] = c[i0]! * (1 - frac) + c[i1]! * frac;
    }
    return out;
  });
  return { sampleRate: clip.sampleRate, length, channels };
}

// ================================================================ WSOLA tempo
/**
 * Pitch-preserving time-stretch (tempo change) using WSOLA
 * (Waveform-Similarity Overlap-Add), the standard time-domain algorithm for
 * speech. Frames of the input are re-positioned onto a synthesis grid at a
 * different hop distance (factor > 1 compresses, factor < 1 stretches); each
 * new frame is aligned to the already-written output by searching for the
 * lag that maximizes cross-correlation, then overlap-added with an
 * equal-power crossfade. Because alignment matches waveform shape rather
 * than resampling, pitch is preserved — unlike `speedClip`.
 */

/** WSOLA analysis frame length (seconds). */
const WSOLA_FRAME_SECONDS = 0.08;
/** Distance between consecutive synthesis frames (seconds). */
const WSOLA_SYNTH_HOP_SECONDS = 0.02;
/** Half-width of the alignment search window (seconds). */
const WSOLA_SEARCH_SECONDS = 0.01;
/** Correlation decimation (every Nth sample) for the coarse search. */
const WSOLA_CORR_STEP = 4;

/** Equal-power overlap-add of `input` at `inPos` into `out` at `outPos`. */
function wsolaOverlapAdd(
  input: Float32Array,
  inPos: number,
  out: Float32Array,
  outPos: number,
  frameSize: number,
  overlap: number
): void {
  for (let i = 0; i < overlap; i++) {
    const p = (i + 0.5) / overlap;
    const wOld = Math.cos((p * Math.PI) / 2);
    const wNew = Math.sin((p * Math.PI) / 2);
    const src = input[Math.min(input.length - 1, inPos + i)] ?? 0;
    out[outPos + i] = out[outPos + i]! * wOld + src * wNew;
  }
  for (let i = overlap; i < frameSize; i++) {
    out[outPos + i] = input[Math.min(input.length - 1, inPos + i)] ?? 0;
  }
}

/** Cross-correlation of input at `inPos` with output at `outPos` (decimated). */
function wsolaCorr(
  input: Float32Array,
  inPos: number,
  out: Float32Array,
  outPos: number,
  overlap: number
): number {
  if (inPos < 0 || inPos + overlap > input.length) return -Infinity;
  let sum = 0;
  for (let i = 0; i < overlap; i += WSOLA_CORR_STEP) {
    sum += (input[inPos + i] ?? 0) * (out[outPos + i] ?? 0);
  }
  return sum;
}

/** Find the lag (in samples) with the best alignment for the next frame. */
function wsolaBestLag(
  input: Float32Array,
  out: Float32Array,
  nominalIn: number,
  outPos: number,
  overlap: number,
  searchRadius: number
): number {
  let best = 0;
  let bestScore = -Infinity;
  // Coarse search, then a fine search around the winner (avoids checking
  // every sample at full resolution — a few thousand ops per frame).
  for (let lag = -searchRadius; lag <= searchRadius; lag += WSOLA_CORR_STEP) {
    const score = wsolaCorr(input, nominalIn + lag, out, outPos, overlap);
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  for (let lag = Math.max(-searchRadius, best - WSOLA_CORR_STEP); lag <= Math.min(searchRadius, best + WSOLA_CORR_STEP); lag++) {
    const score = wsolaCorr(input, nominalIn + lag, out, outPos, overlap);
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  return best;
}

/**
 * One WSOLA pass: given the frame positions, build the stretched output for
 * a single channel and fill any trailing gap so the output never ends in
 * an unwritten-silence tail.
 */
function wsolaChannelPass(
  input: Float32Array,
  frames: number[],
  outLength: number,
  frameSize: number,
  synHop: number,
  overlap: number
): Float32Array {
  const out = new Float32Array(outLength);
  for (let k = 0; k < frames.length; k++) {
    const inPos = frames[k]!;
    const outPos = k * synHop;
    if (k === 0) {
      const n = Math.min(frameSize, outLength);
      for (let i = 0; i < n; i++) out[i] = input[Math.min(input.length - 1, i)] ?? 0;
      continue;
    }
    wsolaOverlapAdd(input, inPos, out, outPos, frameSize, overlap);
  }
  // Fill any trailing region the frame loop didn't reach (input continues at
  // the last frame's position) so a compressed clip doesn't end in silence.
  const lastFrame = frames.length > 0 ? frames[frames.length - 1]! : 0;
  const written = frames.length > 0 ? (frames.length - 1) * synHop + frameSize : 0;
  for (let i = Math.max(0, written); i < outLength; i++) {
    out[i] = input[Math.min(input.length - 1, lastFrame + (i - written))] ?? 0;
  }
  return out;
}

/**
 * Time-stretch a clip at constant pitch (WSOLA). `factor` is the tempo
 * multiplier: factor > 1 is faster/shorter, factor < 1 is slower/longer.
 * Clamped to 0.25×–4×. Pitch is preserved (unlike `speedClip`).
 */
export function tempoClip(clip: AudioClip, factor: number): AudioClip {
  const f = Math.max(0.25, Math.min(4, factor));
  if (Math.abs(f - 1) < 1e-6) return copyClip(clip);
  if (clip.length < 2) return copyClip(clip);

  const sr = clip.sampleRate;
  const frameSize = Math.max(2, Math.round(sr * WSOLA_FRAME_SECONDS));
  const synHop = Math.max(1, Math.round(sr * WSOLA_SYNTH_HOP_SECONDS));
  const anaHop = Math.max(1, Math.round(synHop * f));
  const overlap = frameSize - synHop;
  const searchRadius = Math.max(2, Math.round(sr * WSOLA_SEARCH_SECONDS));
  if (overlap <= 0 || synHop <= 0) return copyClip(clip);

  const outLength = Math.max(1, Math.round(clip.length / f));
  const numCh = clip.channels.length;

  // Mono mix drives the alignment so all channels share one frame path.
  const mono = new Float32Array(clip.length);
  for (let c = 0; c < numCh; c++) {
    const ch = clip.channels[c]!;
    for (let i = 0; i < clip.length; i++) mono[i] += ch[i]! / numCh;
  }

  // Build the frame positions and the mono output in one pass: each frame is
  // aligned against the output produced so far, then overlap-added in place.
  const monoOut = new Float32Array(outLength);
  const frames: number[] = [0];
  const n0 = Math.min(frameSize, outLength);
  for (let i = 0; i < n0; i++) monoOut[i] = mono[i] ?? 0;
  let inPos = 0;
  while (true) {
    const outPos = frames.length * synHop;
    if (outPos + frameSize > outLength) break;
    const nominal = inPos + anaHop;
    const lag = wsolaBestLag(mono, monoOut, nominal, outPos, overlap, searchRadius);
    inPos = nominal + lag;
    frames.push(inPos);
    wsolaOverlapAdd(mono, inPos, monoOut, outPos, frameSize, overlap);
  }
  // Fill the trailing region (input continues at the last frame's position)
  // so a compressed clip doesn't end in unwritten silence.
  const written = (frames.length - 1) * synHop + frameSize;
  for (let i = Math.max(0, written); i < outLength; i++) {
    monoOut[i] = mono[Math.min(mono.length - 1, inPos + (i - written))] ?? 0;
  }

  if (numCh === 1) {
    return { sampleRate: sr, length: outLength, channels: [monoOut] };
  }
  const channels = clip.channels.map((ch) => wsolaChannelPass(ch, frames, outLength, frameSize, synHop, overlap));
  return { sampleRate: sr, length: outLength, channels };
}

// ================================================================ peaks
export interface PeakColumn {
  min: number;
  max: number;
}

/** One min/max peak column per pixel column, mixed to mono. */
export function clipPeaks(clip: AudioClip, width: number): PeakColumn[] {
  const numCh = clip.channels.length;
  const cols = Math.max(1, Math.min(width, clip.length));
  const step = Math.max(1, Math.floor(clip.length / cols));
  const peaks: PeakColumn[] = [];
  for (let x = 0; x < cols; x++) {
    const start = x * step;
    const end = x === cols - 1 ? clip.length : Math.min(clip.length, start + step);
    let min = 0;
    let max = 0;
    for (let i = start; i < end; i++) {
      let v = 0;
      for (let c = 0; c < numCh; c++) v += clip.channels[c]![i]! / numCh;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    peaks.push({ min, max });
  }
  return peaks;
}

// ================================================================ WAV encode
/** Encode a clip as a 16-bit PCM WAV blob (1–2 channels). */
export function clipToWav(clip: AudioClip): Blob {
  const numCh = Math.min(2, Math.max(1, clip.channels.length));
  const sampleRate = clip.sampleRate;
  const bytesPerSample = 2;
  const blockAlign = numCh * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = clip.length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < clip.length; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = Math.max(-1, Math.min(1, clip.channels[c]![i] ?? 0));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

// ================================================================ formatting
/** "m:ss.t" timecode used by the editor transport. */
export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0';
  const totalTenths = Math.round(seconds * 10);
  const m = Math.floor(totalTenths / 600);
  const s = Math.floor((totalTenths % 600) / 10);
  const t = totalTenths % 10;
  return `${m}:${s.toString().padStart(2, '0')}.${t}`;
}
