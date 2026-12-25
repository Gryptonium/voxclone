import { describe, expect, it } from 'vitest';
import { registerSchema, loginSchema, consentSchema, generateSchema, passwordSchema } from '@/lib/validation';
import { checkImpersonationRisk } from '@/lib/safety';
import { RateLimiter } from '@/lib/rate-limit';
import { buildSignedUrl, verifySignedUrl } from '@/lib/signed-url';
import { convertToMp3, parseWavInfo, synthesizeSpeech, inspectAudio, detectFormat } from '@/lib/audio';
import { MockVoiceProvider } from '@/lib/providers/mock';
import { ApiError } from '@/lib/errors';
import { env } from '@/lib/env';
import {
  estimateSynthesisProgress,
  estimateGenerationProgress,
  formatCalibrationSummary,
  MIN_CALIBRATION_SAMPLES,
} from '@/lib/synthesis-progress';

// ============================================== synthesis progress estimate
describe('estimateSynthesisProgress', () => {
  it('starts at 0 and climbs toward 95% for local providers', () => {
    const early = estimateSynthesisProgress({ elapsedSeconds: 0, textLength: 20, providerName: 'selfhosted' });
    expect(early.progress).toBe(0);
    // total = 2 + 20*4*0.1875 (balanced = 4 passes) = 17s; at 170s it is capped
    const mid = estimateSynthesisProgress({ elapsedSeconds: 170, textLength: 20, providerName: 'selfhosted' });
    expect(mid.progress).toBeGreaterThan(0.45);
    expect(mid.progress).toBeLessThanOrEqual(0.95);
    // way past the estimate: capped at 95%, never 1 while still processing
    const late = estimateSynthesisProgress({ elapsedSeconds: 60_000, textLength: 20, providerName: 'selfhosted' });
    expect(late.progress).toBe(0.95);
    expect(late.etaSeconds).toBe(0);
  });

  it('scales the local estimate with the quality tier (fewer diffusion steps = shorter job)', () => {
    const base = { elapsedSeconds: 0, textLength: 20, providerName: 'selfhosted' } as const;
    const fast = estimateSynthesisProgress({ ...base, quality: 'fast' }); // 2 passes (cfg off) -> 2 + 20*2*0.1875 = 9.5 -> 10s
    const balanced = estimateSynthesisProgress({ ...base, quality: 'balanced' }); // 4 passes (cfg off) -> 2 + 20*4*0.1875 = 17s
    const high = estimateSynthesisProgress({ ...base, quality: 'high' }); // 8 steps, cfg on = 16 passes -> 2 + 20*16*0.1875 = 62s
    expect(fast.etaSeconds).toBe(10);
    expect(balanced.etaSeconds).toBe(17);
    expect(high.etaSeconds).toBe(62);
    expect(fast.etaSeconds).toBeLessThan(balanced.etaSeconds);
    expect(balanced.etaSeconds).toBeLessThan(high.etaSeconds);
  });

  it('reports an ETA that shrinks as time passes', () => {
    const t0 = estimateSynthesisProgress({ elapsedSeconds: 0, textLength: 30, providerName: 'selfhosted' });
    const t1 = estimateSynthesisProgress({ elapsedSeconds: 120, textLength: 30, providerName: 'selfhosted' });
    expect(t1.etaSeconds).toBeLessThan(t0.etaSeconds);
    expect(t1.estimated).toBe(true);
  });

  it('uses measured calibration when provided (real steps-per-second)', () => {
    const base = { elapsedSeconds: 0, textLength: 24, providerName: 'selfhosted', quality: 'fast' as const };
    // Fallback: 3/16 s/char/pass * 2 passes = 0.375 s/char -> 2 + 24*0.375 = 11s
    const fallback = estimateSynthesisProgress(base);
    expect(fallback.etaSeconds).toBe(11);
    expect(fallback.calibrated).toBe(false);
    // Measured: 0.5 s/char/pass -> 2 + 24*2*0.5 = 26s and flagged as measured
    const measured = estimateSynthesisProgress({
      ...base,
      calibration: { overheadSeconds: 2, secondsPerCharPerStep: 0.5, measured: true, samples: 3 },
    });
    expect(measured.etaSeconds).toBe(26);
    expect(measured.calibrated).toBe(true);
  });

  it('estimateGenerationProgress passes calibration through', () => {
    const createdAt = '2026-08-07T12:00:00.000Z';
    const nowMs = Date.parse(createdAt) + 10_000; // 10s elapsed
    const est = estimateGenerationProgress({
      createdAt,
      textLength: 20,
      providerName: 'selfhosted',
      quality: 'balanced',
      calibration: { overheadSeconds: 2, secondsPerCharPerStep: 0.4, measured: true, samples: 4 },
      nowMs,
    });
    // total = 2 + 20*4*0.4 = 34s; 10s elapsed -> eta 24
    expect(est.etaSeconds).toBe(24);
    expect(est.calibrated).toBe(true);
  });

  it('treats longer text as a longer job', () => {
    const short = estimateSynthesisProgress({ elapsedSeconds: 60, textLength: 10, providerName: 'selfhosted' });
    const long = estimateSynthesisProgress({ elapsedSeconds: 60, textLength: 500, providerName: 'selfhosted' });
    expect(long.progress).toBeLessThan(short.progress);
  });

  it('uses a fast curve for hosted providers', () => {
    const hosted = estimateSynthesisProgress({ elapsedSeconds: 30, textLength: 100, providerName: 'elevenlabs' });
    // total = 4 + 100*0.25 = 29s -> already capped at 95%
    expect(hosted.progress).toBeGreaterThan(0.9);
    expect(hosted.estimated).toBe(false);
  });

  it('defaults to the local curve when the provider is unknown', () => {
    const unknown = estimateSynthesisProgress({ elapsedSeconds: 10, textLength: 10, providerName: 'custom' });
    expect(unknown.estimated).toBe(true);
    const local = estimateSynthesisProgress({ elapsedSeconds: 10, textLength: 10, providerName: 'selfhosted' });
    expect(unknown.progress).toBe(local.progress);
  });

  it('estimateGenerationProgress derives elapsed from createdAt', () => {
    const createdAt = '2026-08-07T12:00:00.000Z';
    const nowMs = Date.parse(createdAt) + 60_000; // 60s later
    const est = estimateGenerationProgress({ createdAt, textLength: 100, providerName: 'selfhosted', nowMs });
    // elapsed = 60s; total = 2 + 100*4*0.1875 (balanced) = 77s -> ~78%
    expect(est.progress).toBeCloseTo(60 / 77, 3);
    expect(est.etaSeconds).toBe(17);
  });

  it('estimateGenerationProgress never goes negative before creation', () => {
    const createdAt = '2026-08-07T12:00:00.000Z';
    const nowMs = Date.parse(createdAt) - 10_000; // clock skew: before creation
    const est = estimateGenerationProgress({ createdAt, textLength: 20, providerName: 'selfhosted', nowMs });
    expect(est.progress).toBe(0);
    expect(est.etaSeconds).toBeGreaterThan(0);
  });
});

describe('formatCalibrationSummary', () => {
  it('renders measured throughput with sample count', () => {
    expect(
      formatCalibrationSummary({ overheadSeconds: 60, secondsPerCharPerStep: 0.35, measured: true, samples: 4 })
    ).toBe('~0.35 s/char/step, from 4 generations');
    expect(
      formatCalibrationSummary({ overheadSeconds: 60, secondsPerCharPerStep: 1.25, measured: true, samples: 1 })
    ).toBe('~1.3 s/char/step, from 1 generation');
  });

  it('returns null for fallback/unmeasured calibration', () => {
    expect(formatCalibrationSummary(undefined)).toBeNull();
    expect(
      formatCalibrationSummary({ overheadSeconds: 60, secondsPerCharPerStep: 0.88, measured: false, samples: 1 })
    ).toBeNull();
  });

  it('MIN_CALIBRATION_SAMPLES is exposed for UI copy', () => {
    expect(MIN_CALIBRATION_SAMPLES).toBe(2);
  });
});

// ================================================================ validation
describe('validation schemas', () => {
  it('accepts a valid registration', () => {
    const result = registerSchema.safeParse({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      password: 'secure-password-123',
      terms: true,
    });
    expect(result.success).toBe(true);
  });

  it('rejects weak passwords', () => {
    expect(passwordSchema.safeParse('short').success).toBe(false);
    expect(passwordSchema.safeParse('lettersonly').success).toBe(false);
    expect(passwordSchema.safeParse('1234567890').success).toBe(false);
    expect(passwordSchema.safeParse('valid-pass-123').success).toBe(true);
  });

  it('rejects invalid email and missing terms', () => {
    expect(registerSchema.safeParse({ name: 'A', email: 'not-an-email', password: 'secure-password-123', terms: true }).success).toBe(false);
    expect(registerSchema.safeParse({ name: 'A B', email: 'a@b.com', password: 'secure-password-123', terms: false }).success).toBe(false);
  });

  it('accepts login and rejects empty passwords', () => {
    expect(loginSchema.safeParse({ email: 'a@b.com', password: 'x' }).success).toBe(true);
    expect(loginSchema.safeParse({ email: 'a@b.com', password: '' }).success).toBe(false);
  });

  it('requires the consent agreement to be truthy', () => {
    const base = { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker.' };
    expect(consentSchema.safeParse({ ...base, agreed: true }).success).toBe(true);
    expect(consentSchema.safeParse({ ...base, agreed: false }).success).toBe(false);
    expect(consentSchema.safeParse({ ...base, authorizationType: 'FAKE' }).success).toBe(false);
  });

  it('enforces generation bounds', () => {
    expect(generateSchema.safeParse({ voiceProfileId: 'not-a-uuid', text: 'hello world' }).success).toBe(false);
    const ok = {
      voiceProfileId: '3b9f5e6a-8f4b-4b1a-9e2c-7a3f6d1c5b2a',
      text: 'Hello world, this is a test.',
      speed: 1,
      stability: 0.5,
    };
    expect(generateSchema.safeParse(ok).success).toBe(true);
    expect(generateSchema.safeParse({ ...ok, speed: 5 }).success).toBe(false);
    expect(generateSchema.safeParse({ ...ok, outputFormat: 'ogg' }).success).toBe(false);
  });
});

// ================================================================ safety
describe('impersonation screening', () => {
  it('blocks well-known public figures', () => {
    const r = checkImpersonationRisk('Donald Trump');
    expect(r.blocked).toBe(true);
    expect(r.matchedTerms).toContain('trump');
    expect(checkImpersonationRisk('Taylor Swift fan voice').blocked).toBe(true);
  });

  it('blocks deceptive phrases', () => {
    expect(checkImpersonationRisk('celebrity voice pack').blocked).toBe(true);
    expect(checkImpersonationRisk('pretend to be anyone').blocked).toBe(true);
  });

  it('allows ordinary names', () => {
    const r = checkImpersonationRisk('Ada Lovelace', 'My own voice');
    expect(r.blocked).toBe(false);
    expect(checkImpersonationRisk('Jane Doe').blocked).toBe(false);
  });
});

// ================================================================ rate limit
describe('rate limiter', () => {
  it('allows within limit and blocks past it', async () => {
    const limiter = new RateLimiter('unit-test', 2, 60_000);
    expect((await limiter.check('ip-1')).allowed).toBe(true);
    expect((await limiter.check('ip-1')).allowed).toBe(true);
    const third = await limiter.check('ip-1');
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('tracks identifiers independently', async () => {
    const limiter = new RateLimiter('unit-test-2', 1, 60_000);
    expect((await limiter.check('a')).allowed).toBe(true);
    expect((await limiter.check('b')).allowed).toBe(true);
  });
});

// ================================================================ signed URLs
describe('signed URLs', () => {
  it('round-trips a valid URL', () => {
    const url = buildSignedUrl('/api/storage', 'users/u1/generations/a.wav', 'u1', 300);
    const qs = new URL(`http://localhost${url}`).searchParams;
    const payload = verifySignedUrl({
      k: qs.get('k'),
      uid: qs.get('uid'),
      exp: qs.get('exp'),
      sig: qs.get('sig'),
    });
    expect(payload?.key).toBe('users/u1/generations/a.wav');
    expect(payload?.userId).toBe('u1');
  });

  it('rejects expired URLs', () => {
    const url = buildSignedUrl('/api/storage', 'users/u1/generations/a.wav', 'u1', -60);
    const qs = new URL(`http://localhost${url}`).searchParams;
    expect(
      verifySignedUrl({ k: qs.get('k'), uid: qs.get('uid'), exp: qs.get('exp'), sig: qs.get('sig') })
    ).toBeNull();
  });

  it('rejects tampered signatures', () => {
    const url = buildSignedUrl('/api/storage', 'users/u1/generations/a.wav', 'u1', 300);
    const qs = new URL(`http://localhost${url}`).searchParams;
    const sig = (qs.get('sig') ?? '').slice(0, -1) + (qs.get('sig')?.endsWith('0') ? '1' : '0');
    expect(verifySignedUrl({ k: qs.get('k'), uid: qs.get('uid'), exp: qs.get('exp'), sig })).toBeNull();
  });
});

// ================================================================ WAV + mock
describe('audio synthesis and inspection', () => {
  it('produces a valid WAV with metadata', () => {
    const { buffer, durationSeconds } = synthesizeSpeech({
      text: 'This is a test sentence for the unit tests.',
      speed: 1,
      includeDisclosure: true,
    });
    expect(buffer.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(buffer.subarray(8, 12).toString('latin1')).toBe('WAVE');
    const info = parseWavInfo(buffer);
    expect(info.durationSeconds).toBeGreaterThan(2);
    expect(info.sampleRate).toBeGreaterThan(0);
    expect(durationSeconds).toBeGreaterThan(2);
  });

  it('matches browser-recorder MIME types with codec parameters', () => {
    // MediaRecorder emits `audio/webm;codecs=opus` — the `;codecs=` suffix
    // must not prevent a format match (regression: UNSUPPORTED_FORMAT).
    expect(detectFormat('recording-1725.webm', 'audio/webm;codecs=opus')).toBe('webm');
    expect(detectFormat('recording-1725.m4a', 'audio/mp4;codecs=mp4a.40.2')).toBe('m4a');
    expect(detectFormat('recording-1725.m4a', 'audio/x-m4a')).toBe('m4a');
    expect(detectFormat('sample.wav', 'audio/wav')).toBe('wav');
    expect(detectFormat('sample.mp3', 'audio/mpeg')).toBe('mp3');
    expect(detectFormat('evil.exe', 'application/octet-stream')).toBeNull();
  });

  it('converts edited WAV to MP3 with AI-disclosure ID3 metadata', async () => {
    const { buffer } = synthesizeSpeech({ text: 'Convert me to an MP3 file please.', includeDisclosure: false });
    const mp3 = await convertToMp3(buffer, {
      comment: 'AI-generated speech via VoxClone Studio',
      ISFT: 'VoxClone Studio 1.0 (edited audio)',
    });
    expect(mp3.length).toBeGreaterThan(0);
    expect(mp3.length).toBeLessThan(buffer.length / 2); // compressed
    // ffmpeg writes an ID3v2 tag up front; the ASCII disclosure tags survive
    // verbatim in the ISO-8859-1 text frames.
    expect(mp3.subarray(0, 3).toString('latin1')).toBe('ID3');
    expect(mp3.includes(Buffer.from('VoxClone Studio 1.0 (edited audio)', 'latin1'))).toBe(true);
  });

  it('inspects a valid WAV and rejects impostors', async () => {
    const { buffer } = synthesizeSpeech({ text: 'Inspect me please, thank you very much indeed.', includeDisclosure: false });
    const info = await inspectAudio(buffer, 'sample.wav', 'audio/wav');
    expect(info.format).toBe('wav');
    expect(info.inspectedBy).toBe('wav-parser');
    expect(info.durationSeconds).toBeGreaterThan(1);

    await expect(inspectAudio(Buffer.from('definitely not audio data at all'.repeat(20)), 'fake.wav', 'audio/wav')).rejects.toMatchObject({
      code: 'INVALID_AUDIO',
    });
    await expect(inspectAudio(buffer, 'evil.exe', 'application/octet-stream')).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    });
  });
});

describe('mock voice provider', () => {
  it('starts pending without samples and ready with samples', async () => {
    const provider = new MockVoiceProvider();
    const created = await provider.createVoiceProfile({ externalUserId: 'u1', name: 'v', speakerName: 's', samples: [] });
    expect(created.status.status).toBe('pending');
    const withSamples = await provider.createVoiceProfile({ externalUserId: 'u1', name: 'v', speakerName: 's', samples: [{ id: 's1', durationSeconds: 5, format: 'wav' }] });
    expect(withSamples.status.status).toBe('ready');
  });

  it('generates WAV audio and fails loudly on demand', async () => {
    const provider = new MockVoiceProvider();
    const created = await provider.createVoiceProfile({ externalUserId: 'u1', name: 'v', speakerName: 's', samples: [{ id: 's1', durationSeconds: 5, format: 'wav' }] });
    const gen = await provider.generateSpeech({
      providerProfileId: created.providerProfileId,
      text: 'A perfectly normal sentence for the mock provider.',
      language: 'en-US',
      speed: 1,
      stability: 0.5,
      outputFormat: 'wav',
      includeAudibleDisclosure: true,
    });
    expect(gen.format).toBe('wav');
    expect(gen.audio.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(gen.durationSeconds).toBeGreaterThan(2);
    expect(gen.metadata['ISFT']).toContain('VoxClone');

    await expect(
      provider.generateSpeech({
        providerProfileId: created.providerProfileId,
        text: 'This should FAIL the provider.',
        language: 'en-US',
        speed: 1,
        stability: 0.5,
        outputFormat: 'wav',
        includeAudibleDisclosure: false,
      })
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', status: 502 });

    await provider.deleteVoiceProfile(created.providerProfileId);
  });
});

// ================================================================ env
describe('environment validation', () => {
  it('exposes validated configuration', () => {
    expect(env.JWT_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(env.VOICE_PROVIDER).toBe('mock');
    expect(env.VOCLONE_MIN_SAMPLE_SECONDS).toBe(2);
  });
});
