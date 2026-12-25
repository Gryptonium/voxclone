import { describe, expect, it } from 'vitest';
import { analyzeReferenceQuality, writeWavPcm } from '@/lib/audio';

/** 0.5s of near-silent 16-bit PCM mono WAV at 8000 Hz. */
const tinyWav = writeWavPcm({
  sampleRate: 8000,
  channels: 1,
  pcm16: Buffer.alloc(8000 * 2, 0),
});

describe('analyzeReferenceQuality', () => {
  it('flags samples that are too short', async () => {
    const report = await analyzeReferenceQuality(tinyWav, 'sample.wav', 'audio/wav');
    expect(report.warnings.some((w) => w.includes('Very short'))).toBe(true);
  });

  it('never throws on an undecodable buffer', async () => {
    const report = await analyzeReferenceQuality(Buffer.from('not audio at all'), 'x.wav', 'audio/wav');
    expect(Array.isArray(report.warnings)).toBe(true);
  });

  it('returns an empty warning list shape for a plausible-length sample', async () => {
    // 10 seconds of silence clears the duration checks; the volume check may
    // or may not fire depending on whether FFmpeg exists in the test
    // environment — only the shape is asserted.
    const tenSeconds = writeWavPcm({
      sampleRate: 8000,
      channels: 1,
      pcm16: Buffer.alloc(8000 * 10 * 2, 0),
    });
    const report = await analyzeReferenceQuality(tenSeconds, 'sample.wav', 'audio/wav');
    expect(report.warnings.some((w) => w.includes('Very short'))).toBe(false);
  });
});
