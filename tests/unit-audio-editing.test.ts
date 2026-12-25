import { describe, expect, it } from 'vitest';
import { parseWavInfo } from '@/lib/audio';
import {
  type AudioClip,
  amplifyClip,
  clipDuration,
  clipPeaks,
  clipToWav,
  deleteRegion,
  fadeRegion,
  formatTimecode,
  normalizeClip,
  reverseRegion,
  silenceRegion,
  speedClip,
  tempoClip,
  trimClip,
} from '@/lib/audio-editing';

/** Build a clip from plain arrays at a sample rate of 1000 Hz (1 sample = 1ms). */
function clipFrom(channels: number[][], sampleRate = 1000): AudioClip {
  const length = Math.max(...channels.map((c) => c.length));
  return {
    sampleRate,
    length,
    channels: channels.map((c) => {
      const out = new Float32Array(length);
      out.set(c);
      return out;
    }),
  };
}

const ramp = Array.from({ length: 100 }, (_, i) => (i - 50) / 50); // -1 .. 0.98

/** Zero crossings per second — a pitch proxy (440 Hz sine -> ~880/s). */
function zeroCrossingsPerSecond(data: Float32Array, sampleRate: number): number {
  let crossings = 0;
  for (let i = 1; i < data.length; i++) {
    if ((data[i - 1]! < 0 && data[i]! >= 0) || (data[i - 1]! > 0 && data[i]! <= 0)) crossings++;
  }
  return crossings / (data.length / sampleRate);
}

describe('audio editing engine', () => {
  it('clipDuration and formatTimecode agree with sample rate', () => {
    const clip = clipFrom([ramp], 1000);
    expect(clipDuration(clip)).toBe(0.1);
    expect(formatTimecode(0)).toBe('0:00.0');
    expect(formatTimecode(65.4)).toBe('1:05.4');
  });

  it('trimClip keeps only the requested region', () => {
    const clip = clipFrom([ramp], 1000);
    const trimmed = trimClip(clip, 0.02, 0.06); // samples 20..60
    expect(trimmed.length).toBe(40);
    expect(trimmed.channels[0]![0]).toBeCloseTo(ramp[20]!);
    expect(trimmed.channels[0]![39]).toBeCloseTo(ramp[59]!);
    // Original is untouched.
    expect(clip.length).toBe(100);
  });

  it('deleteRegion splices the audio together', () => {
    const clip = clipFrom([ramp], 1000);
    const spliced = deleteRegion(clip, 0.02, 0.06); // remove samples 20..60
    expect(spliced.length).toBe(60);
    expect(spliced.channels[0]![0]).toBeCloseTo(ramp[0]!);
    expect(spliced.channels[0]![19]).toBeCloseTo(ramp[19]!);
    expect(spliced.channels[0]![20]).toBeCloseTo(ramp[60]!);
    expect(spliced.channels[0]![59]).toBeCloseTo(ramp[99]!);
  });

  it('silenceRegion zeroes the region', () => {
    const clip = clipFrom([ramp], 1000);
    const silenced = silenceRegion(clip, 0.02, 0.06);
    for (let i = 20; i < 60; i++) expect(silenced.channels[0]![i]).toBe(0);
    expect(silenced.channels[0]![10]).toBeCloseTo(ramp[10]!);
    expect(silenced.channels[0]![80]).toBeCloseTo(ramp[80]!);
  });

  it('reverseRegion plays the region backwards', () => {
    const clip = clipFrom([ramp], 1000);
    const reversed = reverseRegion(clip, 0.02, 0.06);
    expect(reversed.channels[0]![20]).toBeCloseTo(ramp[59]!);
    expect(reversed.channels[0]![59]).toBeCloseTo(ramp[20]!);
    // Outside the region is untouched.
    expect(reversed.channels[0]![10]).toBeCloseTo(ramp[10]!);
  });

  it('fadeRegion ramps in and out with equal-power curves', () => {
    const clip = clipFrom([new Array(100).fill(1)], 1000);
    const fadeIn = fadeRegion(clip, 0, 0.1, 'in');
    const fadeOut = fadeRegion(clip, 0, 0.1, 'out');
    // Gain is p = i / (n-1) so endpoints hit exactly 0 and 1.
    const mid = 50 / 99;
    expect(fadeIn.channels[0]![0]).toBeCloseTo(0, 6);
    expect(fadeIn.channels[0]![50]).toBeCloseTo(Math.sin((mid * Math.PI) / 2), 6);
    expect(fadeIn.channels[0]![99]).toBeCloseTo(1, 6);
    expect(fadeOut.channels[0]![0]).toBeCloseTo(1, 6);
    expect(fadeOut.channels[0]![50]).toBeCloseTo(Math.cos((mid * Math.PI) / 2), 6);
    expect(fadeOut.channels[0]![99]).toBeCloseTo(0, 6);
  });

  it('amplifyClip scales and clamps to [-1, 1]', () => {
    const clip = clipFrom([ramp], 1000);
    const louder = amplifyClip(clip, 2);
    expect(louder.channels[0]![0]).toBeCloseTo(-1); // -1 * 2 clamped
    expect(louder.channels[0]![30]).toBeCloseTo(-0.8, 6); // -0.4 * 2
    const quieter = amplifyClip(clip, 0.5);
    expect(quieter.channels[0]![30]).toBeCloseTo(-0.2, 6);
  });

  it('normalizeClip raises the peak to the target', () => {
    const quiet = clipFrom([Array.from({ length: 50 }, (_, i) => (i / 50) * 0.25)], 1000);
    const norm = normalizeClip(quiet);
    let peak = 0;
    for (let i = 0; i < norm.length; i++) peak = Math.max(peak, Math.abs(norm.channels[0]![i]!));
    expect(peak).toBeCloseTo(0.95, 6);
  });

  it('speedClip resamples: 2x halves length, 0.5x doubles it', () => {
    const clip = clipFrom([ramp], 1000);
    const faster = speedClip(clip, 2);
    expect(faster.length).toBe(50);
    expect(faster.channels[0]![0]).toBeCloseTo(ramp[0]!);
    expect(faster.channels[0]![10]).toBeCloseTo(ramp[20]!); // pos = 10 * 2
    const slower = speedClip(clip, 0.5);
    expect(slower.length).toBe(200);
    expect(slower.channels[0]![100]).toBeCloseTo(ramp[50]!);
  });

  it('clipPeaks produces one min/max column per requested width', () => {
    const clip = clipFrom([ramp], 1000);
    const peaks = clipPeaks(clip, 10);
    expect(peaks).toHaveLength(10);
    expect(peaks[0]!.min).toBeLessThanOrEqual(0);
    expect(peaks[0]!.max).toBeGreaterThanOrEqual(0);
  });

  it('clipToWav emits a valid 16-bit PCM header and samples', async () => {
    const clip = clipFrom([[1, -1, 0, 0.5]], 8000);
    const blob = clipToWav(clip);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('WAVE');
    const view = new DataView(bytes.buffer);
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(8000);
    expect(view.getUint16(34, true)).toBe(16); // 16-bit
    expect(view.getUint32(40, true)).toBe(4 * 2); // 4 samples * 2 bytes
    expect(view.getInt16(44, true)).toBe(32767); // +1.0
    expect(view.getInt16(46, true)).toBe(-32768); // -1.0
    expect(view.getInt16(48, true)).toBe(0);
    // DataView truncates toward zero, so 0.5 * 32767 = 16383.5 -> 16383.
    expect(view.getInt16(50, true)).toBe(16383);
  });

  it('tempoClip changes length without resampling', () => {
    const clip = clipFrom([ramp], 1000);
    expect(tempoClip(clip, 2).length).toBe(50);
    expect(tempoClip(clip, 0.5).length).toBe(200);
    const same = tempoClip(clip, 1);
    expect(same.length).toBe(clip.length);
    expect(same.channels[0]![10]).toBeCloseTo(ramp[10]!);
  });

  it('tempoClip preserves pitch while speedClip shifts it (zero-crossing test)', () => {
    // 440 Hz sine, 1 s at 44.1 kHz -> ~880 zero crossings per second.
    const sr = 44100;
    const sine = Array.from({ length: sr }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / sr));
    const clip = clipFrom([sine], sr);
    const inputRate = zeroCrossingsPerSecond(clip.channels[0]!, sr);
    expect(inputRate).toBeGreaterThan(800);
    expect(inputRate).toBeLessThan(960);

    // Slowed to 0.5x: WSOLA doubles the duration but keeps ~880 crossings/s.
    const slowTempo = tempoClip(clip, 0.5);
    expect(slowTempo.length).toBe(sr * 2);
    expect(zeroCrossingsPerSecond(slowTempo.channels[0]!, sr)).toBeCloseTo(inputRate, -1);

    // Speeded to 1.25x: shorter, still ~880 crossings/s.
    const fastTempo = tempoClip(clip, 1.25);
    expect(zeroCrossingsPerSecond(fastTempo.channels[0]!, sr)).toBeCloseTo(inputRate, -1);

    // Contrast: resampling at 0.5x halves the pitch -> ~440 crossings/s.
    const slowResample = speedClip(clip, 0.5);
    expect(zeroCrossingsPerSecond(slowResample.channels[0]!, sr)).toBeLessThan(560);
  });

  it('tempoClip fills the tail instead of ending in silence', () => {
    const sr = 44100;
    const sine = Array.from({ length: sr }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / sr));
    const clip = clipFrom([sine], sr);
    const compressed = tempoClip(clip, 2);
    const tail = compressed.channels[0]!.subarray(compressed.length - 2000);
    let peak = 0;
    for (let i = 0; i < tail.length; i++) peak = Math.max(peak, Math.abs(tail[i]!));
    expect(peak).toBeGreaterThan(0.3);
  });

  it('clipToWav round-trips through the server WAV parser (save-route validation)', async () => {
    const clip = clipFrom(
      [
        Array.from({ length: 1000 }, (_, i) => Math.sin((i / 1000) * Math.PI * 4) * 0.5),
      ],
      24000
    );
    const bytes = Buffer.from(await clipToWav(clip).arrayBuffer());
    const info = parseWavInfo(bytes);
    expect(info.sampleRate).toBe(24000);
    expect(info.channels).toBe(1);
    expect(info.durationSeconds).toBeCloseTo(1000 / 24000, 6);
  });

  it('tempoClip stretches stereo channels with the same frame positions', () => {
    const clip = clipFrom(
      [
        Array.from({ length: 8000 }, (_, i) => Math.sin((2 * Math.PI * 220 * i) / 8000)),
        Array.from({ length: 8000 }, (_, i) => Math.sin((2 * Math.PI * 330 * i) / 8000) * 0.5),
      ],
      8000
    );
    const stretched = tempoClip(clip, 0.5);
    expect(stretched.channels).toHaveLength(2);
    expect(stretched.length).toBe(16000);
    expect(zeroCrossingsPerSecond(stretched.channels[0]!, 8000)).toBeGreaterThan(400);
    expect(zeroCrossingsPerSecond(stretched.channels[1]!, 8000)).toBeGreaterThan(600);
  });

  it('clipToWav interleaves stereo channels', async () => {
    const clip = clipFrom(
      [
        [0.5, 0.25],
        [-0.5, -0.25],
      ],
      8000
    );
    const bytes = new Uint8Array(await clipToWav(clip).arrayBuffer());
    const view = new DataView(bytes.buffer);
    expect(view.getUint16(22, true)).toBe(2); // stereo
    expect(view.getInt16(44, true)).toBe(16383);
    expect(view.getInt16(46, true)).toBe(-16384);
    expect(view.getInt16(48, true)).toBe(8191);
    expect(view.getInt16(50, true)).toBe(-8192);
  });
});
