/**
 * Director Milestone 2 gap-closure tests (M2 recovery milestone).
 *
 * Closes the historical M2 acceptance gaps with dedicated evidence:
 *   - cache hit / cache miss / force-regenerate (generation-affecting controls)
 *   - pause-ordering: assembly input order is audio1, silence(A), audio2, ...
 *   - assembly: ordering, silence insertion, output path/metadata, integrity
 *   - failure retention: completed segments survive a failed segment
 *   - retry: only the failed segment regenerates; cached successes are reused
 *   - provider mapping regression: Pocket capability mapping
 *
 * Provider inference is the built-in mock provider (VOICE_PROVIDER=mock from
 * tests/setup-env.ts) — no real TTS model is required. FFmpeg is replaced by
 * a deterministic fake that writes REAL WAV bytes (silences at the requested
 * durations; the concatenated artifact embeds its ordered input list), so the
 * actual assembly command/input ordering is verified, not just plan values.
 * The real FFmpeg path is exercised end-to-end by the live engine acceptance run.
 */
import { describe, expect, it, vi, afterAll } from 'vitest';
import { rm } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import type { DirectorSegment, DeliveryPlan } from '@/lib/director/types';

// Deterministic fake for the two FFmpeg invocation sites in generation.ts.
const ff = vi.hoisted(() => {
  return {
    silences: [] as number[], // requested durations, in call order
  };
});

function wavBytes(sampleRate: number, data: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate (16-bit)
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

vi.mock('node:child_process', () => ({
  execFile: (
    _cmd: string,
    args: string[],
    _opts: unknown,
    cb?: (error: Error | null, stdout?: string, stderr?: string) => void,
  ) => {
    const callback = cb as (error: Error | null, stdout?: string, stderr?: string) => void;
    // Fully synchronous fake: writes real WAV bytes and fires the callback
    // before returning, so no async machinery can stall the caller's promise.
    try {
      if (args.some((a) => typeof a === 'string' && a.startsWith('anullsrc'))) {
        // Silence generation: -f lavfi -i anullsrc=... -t <sec> ... <out>
        const t = parseFloat(args[args.indexOf('-t') + 1]);
        const out = args[args.length - 1];
        ff.silences.push(t);
        writeFileSync(out, wavBytes(24000, Buffer.alloc(Math.round(t * 24000) * 2)));
        callback(null, '', '');
      } else if (args.includes('concat')) {
        // Concat: -f concat -safe 0 -i <list> ... <out>. The produced
        // artifact embeds its ordered inputs so the final file itself
        // carries the ordering evidence.
        const listPath = args[args.indexOf('-i') + 1];
        const list = readFileSync(listPath, 'utf8');
        const files = list
          .trim()
          .split('\n')
          .map((l) => l.replace(/^file '/, '').replace(/'$/, ''));
        const payload = Buffer.from(files.map((f) => f.split(/[\\/]/).pop()).join('|'), 'latin1');
        writeFileSync(args[args.length - 1], wavBytes(24000, payload));
        callback(null, '', '');
      } else {
        callback(new Error(`unexpected ffmpeg invocation: ${args.join(' ')}`));
      }
    } catch (e) {
      callback(e instanceof Error ? e : new Error(String(e)));
    }
  },
}));

// Mock the voice-registration boundary (the mock provider needs no profile).
vi.mock('../src/lib/services/voice', () => ({
  ensureVoiceForEngine: vi.fn(async (_uid: string, voiceId: string) => `mock-${voiceId}`),
}));

// M19: the Director segment path now consults the subscription layer for
// engine entitlements and credit accounting. These offline tests run against
// a synthetic user id with no DB row — mock the subscription boundary so the
// tests keep exercising cache/assembly/failure semantics, not provisioning.
// Real accounting behavior is covered by tests/integration/m19-enforcement.test.ts.
vi.mock('../src/lib/subscription', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/subscription')>();
  return {
    ...actual,
    userIsAdminPlaceholder: undefined, // shape guard; real fns overridden below
    userEngineDecision: vi.fn(async () => ({ allowed: true })),
    canCreateVoice: vi.fn(async () => ({ allowed: true })),
    reserveCredits: vi.fn(async (input: { estimatedCredits?: number; operation: string }) => ({
      ok: true,
      ledgerId: `mock-ledger-${Math.random().toString(36).slice(2)}`,
      estimatedCredits: input.estimatedCredits ?? 0,
      replayed: false,
      balance: { allowance: 600, used: 0, remaining: 600 },
    })),
    settleUsage: vi.fn(async (input: { ledgerId: string }) => ({
      ledgerId: input.ledgerId,
      settledCredits: 0,
      releasedCredits: 0,
      status: 'settled',
      balance: { allowance: 600, used: 0, remaining: 600 },
    })),
    releaseUsage: vi.fn(async (input: { ledgerId: string }) => ({
      ledgerId: input.ledgerId,
      settledCredits: 0,
      releasedCredits: 0,
      status: 'released',
      balance: { allowance: 600, used: 0, remaining: 600 },
    })),
  };
});
vi.mock('../src/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/auth')>();
  return { ...actual, userIsAdmin: vi.fn(async () => false) };
});

import {
  segmentFingerprint,
  generateDirectorSegment,
  assembleNarration,
  type SegmentGenerationResult,
} from '@/lib/director/generation';
import { getStorage } from '@/lib/storage';
import { mapDeliveryToProvider } from '@/lib/providers/capabilities';
import { buildLimiterFilter } from '@/lib/director/narration-mastering';

const USER = 'm2-user';
let runCounter = 0;
/** Unique voice per test run → isolated cache namespaces, no cleanup coupling. */
const VOICE = () => `voice-m2-${++runCounter}`;

function seg(overrides: Partial<DirectorSegment> & { id: number }): DirectorSegment {
  return {
    text: `Segment ${overrides.id} narration text.`,
    purpose: 'explanation',
    tone: 'explanatory',
    speed: 1,
    energy: 'Medium',
    emphasis: [],
    pauseAfterMs: 0,
    ...overrides,
  };
}

function plan(segments: DirectorSegment[]): DeliveryPlan {
  return {
    id: 'plan-m2',
    createdAt: new Date().toISOString(),
    script: segments.map((s) => s.text).join(' '),
    deliveryInstructions: '',
    overall: { style: 'clear', pace: 'moderate', energy: 'medium', expressiveness: 'moderate' },
    segments,
    estimatedDurationSeconds: segments.length * 2,
  };
}

async function generateAll(segments: DirectorSegment[], voice: string, engine = 'mock'): Promise<SegmentGenerationResult[]> {
  const results: SegmentGenerationResult[] = [];
  for (const s of segments) {
    const r = await generateDirectorSegment({ userId: USER, segment: s, voiceId: voice, engine });
    expect(r.status).toBe('complete');
    results.push(r);
  }
  return results;
}

afterAll(async () => {
  await rm('tests/.tmp-storage/users/m2-user', { recursive: true, force: true }).catch(() => {});
});

// ---------------------------------------------------------------------------
// Step 6 — Cache behavior
// ---------------------------------------------------------------------------

describe('M2: segment cache behavior', () => {
  it('cache hit: same text/voice/engine/director controls → reuse without provider inference', async () => {
    const voice = VOICE();
    const segment = seg({ id: 1, pauseAfterMs: 250, speed: 0.9 });

    const first = await generateDirectorSegment({ userId: USER, segment, voiceId: voice, engine: 'mock' });
    expect(first.status).toBe('complete');
    const fp = segmentFingerprint(segment, voice, 'mock');
    expect(first.audioKey).toBe(`users/${USER}/director-segments/${fp}.wav`);
    expect(await getStorage().exists(first.audioKey!)).toBe(true);

    const second = await generateDirectorSegment({ userId: USER, segment, voiceId: voice, engine: 'mock' });
    expect(second.status).toBe('complete');
    expect(second.audioKey).toBe(first.audioKey);
    expect(second.generationTimeMs).toBe(0); // served from cache
    // Real duration is read back from the cached WAV (no provider inference).
    expect(second.durationSeconds).toBeGreaterThan(0);
  });

  it('cache miss: changing one generation-affecting control regenerates only that segment', async () => {
    const voice = VOICE();
    const base = seg({ id: 1, speed: 1 });
    const first = await generateDirectorSegment({ userId: USER, segment: base, voiceId: voice, engine: 'mock' });
    expect(first.status).toBe('complete');

    // pauseAfterMs affects assembly, NOT synthesis → same fingerprint (hit).
    const pauseChanged = await generateDirectorSegment({
      userId: USER, segment: { ...base, pauseAfterMs: 500 }, voiceId: voice, engine: 'mock',
    });
    expect(pauseChanged.audioKey).toBe(first.audioKey);

    // speed IS a generation-affecting control → miss and regenerate.
    const speedChanged = await generateDirectorSegment({
      userId: USER, segment: { ...base, speed: 1.2 }, voiceId: voice, engine: 'mock',
    });
    expect(speedChanged.status).toBe('complete');
    expect(speedChanged.audioKey).not.toBe(first.audioKey);
    expect(speedChanged.generationTimeMs).toBeGreaterThan(0);

    // The original entry remains reusable for the unchanged segment.
    const reuse = await generateDirectorSegment({ userId: USER, segment: base, voiceId: voice, engine: 'mock' });
    expect(reuse.audioKey).toBe(first.audioKey);
    expect(reuse.generationTimeMs).toBe(0);
  });

  it('cache is engine-aware: identical segment under different engine keys never collides', async () => {
    const segment = seg({ id: 1 });
    const fpPocket = segmentFingerprint(segment, 'voice-1', 'pocket');
    // Legacy engine key stays addressable as a historical data key (never an
    // executable route); it must still be isolated from Pocket results.
    const fpLegacy = segmentFingerprint(segment, 'voice-1', 'chatterbox');
    expect(fpPocket).not.toBe(fpLegacy);
    // Same engine defaulting: omitting the engine equals 'pocket' (the sole engine).
    expect(segmentFingerprint(segment, 'voice-1')).toBe(fpPocket);
    // Text sensitivity: changed text produces a different key.
    expect(segmentFingerprint(seg({ id: 1, text: 'Other words entirely.' }), 'voice-1', 'pocket'))
      .not.toBe(fpPocket);
  });

  it('forceRegenerate bypasses the cache for the target segment only', async () => {
    const voice = VOICE();
    const a = seg({ id: 1 });
    const b = seg({ id: 2, text: 'Second segment stays cached.' });
    const a1 = await generateDirectorSegment({ userId: USER, segment: a, voiceId: voice, engine: 'mock' });
    const b1 = await generateDirectorSegment({ userId: USER, segment: b, voiceId: voice, engine: 'mock' });
    expect(a1.status).toBe('complete');
    expect(b1.status).toBe('complete');

    const a2 = await generateDirectorSegment({ userId: USER, segment: a, voiceId: voice, engine: 'mock', forceRegenerate: true });
    expect(a2.status).toBe('complete');
    expect(a2.generationTimeMs).toBeGreaterThan(0); // provider genuinely re-ran

    // Unrelated segment still served from cache (no global invalidation).
    const b2 = await generateDirectorSegment({ userId: USER, segment: b, voiceId: voice, engine: 'mock' });
    expect(b2.generationTimeMs).toBe(0);
    expect(b2.audioKey).toBe(b1.audioKey);
  });
});

// ---------------------------------------------------------------------------
// Step 7 — Pause ordering (assembly-level)
// ---------------------------------------------------------------------------

describe('M2: pause ordering in assembly', () => {
  it('assembles audio1, silence(A), audio2, silence(B), audio3 — verified from the actual concat input', async () => {
    const voice = VOICE();
    const segments = [
      seg({ id: 1, pauseAfterMs: 600 }),
      seg({ id: 2, pauseAfterMs: 300 }),
      seg({ id: 3 }),
    ];
    const results = await generateAll(segments, voice);
    ff.silences.length = 0;

    const out = await assembleNarration(USER, plan(segments), results);

    // Read back the assembled artifact: its embedded input list proves the
    // ordering audio1 → silence(A) → audio2 → silence(B) → audio3.
    const stored = await getStorage().get(out.storageKey);
    expect(stored).toBeTruthy();
    const payload = stored!.body.subarray(44).toString('latin1');
    const names = payload.split('|');
    expect(names).toEqual(['seg-0.wav', 'silence-0.wav', 'seg-1.wav', 'silence-1.wav', 'seg-2.wav']);

    // The requested silence durations were recorded in plan order; the
    // embedded input list above proves the actual concat ordering. Together:
    // audio1, silence(600ms), audio2, silence(300ms), audio3.
    expect(ff.silences).toEqual([0.6, 0.3]);

    expect(out.durationSeconds).toBeGreaterThan(0);
    expect(out.storageKey).toContain(`users/${USER}/director-narrations/`);
    expect(out.url).toContain('/api/storage');
  });
});

// ---------------------------------------------------------------------------
// Step 8 — Assembly integrity
// ---------------------------------------------------------------------------

describe('M2: assembly integrity', () => {
  it('stores the final narration with correct metadata, signed URL, and truthful duration', async () => {
    const voice = VOICE();
    const segments = [seg({ id: 1 }), seg({ id: 2 })];
    const results = await generateAll(segments, voice);

    const out = await assembleNarration(USER, plan(segments), results);
    expect(out.storageKey).toMatch(/^users\/m2-user\/director-narrations\/[0-9a-f-]+\.wav$/);
    expect(out.url).toContain('sig=');

    const stored = await getStorage().get(out.storageKey);
    expect(stored).toBeTruthy();
    expect(stored!.body.subarray(0, 4).toString('latin1')).toBe('RIFF');
    // Final artifact embeds ALL completed segments in plan order.
    const payload = stored!.body.subarray(44).toString('latin1');
    expect(payload).toBe('seg-0.wav|seg-1.wav');
    // Duration is derived from the assembled file itself (truthful, > 0).
    expect(out.durationSeconds).toBeCloseTo(stored!.body.readUInt32LE(40) / (24000 * 2), 1);
  });

  it('refuses to assemble when a completed segment has no audio key (no silent skip)', async () => {
    const segments = [seg({ id: 1 }), seg({ id: 2 })];
    const results: SegmentGenerationResult[] = [
      { segmentId: 1, status: 'complete', generationTimeMs: 5 },
      { segmentId: 2, status: 'complete', audioKey: 'users/x/director-segments/does-not-exist.wav', generationTimeMs: 5 },
    ];
    await expect(assembleNarration(USER, plan(segments), results)).rejects.toThrow(/no audio/);
  });

  it('refuses to assemble when completed audio is missing from storage (truthful failure)', async () => {
    const segments = [seg({ id: 1 })];
    const results: SegmentGenerationResult[] = [
      { segmentId: 1, status: 'complete', audioKey: 'users/x/director-segments/vanished.wav', generationTimeMs: 5 },
    ];
    await expect(assembleNarration(USER, plan(segments), results)).rejects.toThrow(/missing from storage/);
  });
});

// ---------------------------------------------------------------------------
// Steps 9-10 — Failure retention + retry
// ---------------------------------------------------------------------------

describe('M2: failure retention and per-segment retry', () => {
  it('failed segment is reported truthfully; completed audio stays stored and referenced', async () => {
    const voice = VOICE();
    const s1 = seg({ id: 1, text: 'First segment completes.' });
    const s2 = seg({ id: 2, text: 'Second segment fails.' });
    const s3 = seg({ id: 3, text: 'Third segment completes.' });

    const r1 = await generateDirectorSegment({ userId: USER, segment: s1, voiceId: voice, engine: 'mock' });
    expect(r1.status).toBe('complete');

    // Failure injection: unknown engine is the truthful provider-boundary
    // failure path (createProvider throws; no environment damage).
    const rFail = await generateDirectorSegment({ userId: USER, segment: s2, voiceId: voice, engine: 'no-such-engine' });
    expect(rFail.status).toBe('error');
    expect(rFail.error).toBeTruthy();
    expect(rFail.audioKey).toBeUndefined();

    const r3 = await generateDirectorSegment({ userId: USER, segment: s3, voiceId: voice, engine: 'mock' });
    expect(r3.status).toBe('complete');

    // Completed segments' audio remains stored and referenced.
    for (const r of [r1, r3]) {
      expect(r.audioKey).toBeTruthy();
      expect(await getStorage().exists(r.audioKey!)).toBe(true);
    }
  });

  it('retry after failure regenerates only the failed segment and reuses cached successes', async () => {
    const voice = VOICE();
    const s1 = seg({ id: 1, text: 'Retry case first segment.' });
    const s2 = seg({ id: 2, text: 'Retry case second segment.' });

    // First pass: segment 1 succeeds, segment 2 fails.
    const r1 = await generateDirectorSegment({ userId: USER, segment: s1, voiceId: voice, engine: 'mock' });
    expect(r1.status).toBe('complete');
    const r2fail = await generateDirectorSegment({ userId: USER, segment: s2, voiceId: voice, engine: 'no-such-engine' });
    expect(r2fail.status).toBe('error');

    // Retry: segment 1 is unchanged → cache reuse; segment 2 regenerates.
    const r1again = await generateDirectorSegment({ userId: USER, segment: s1, voiceId: voice, engine: 'mock' });
    expect(r1again.status).toBe('complete');
    expect(r1again.audioKey).toBe(r1.audioKey);
    expect(r1again.generationTimeMs).toBe(0);

    const r2retry = await generateDirectorSegment({ userId: USER, segment: s2, voiceId: voice, engine: 'mock' });
    expect(r2retry.status).toBe('complete');
    expect(r2retry.generationTimeMs).toBeGreaterThan(0);

    // The recovered narration assembles to completion.
    const out = await assembleNarration(USER, plan([s1, s2]), [r1again, r2retry]);
    const stored = await getStorage().get(out.storageKey);
    expect(stored!.body.subarray(44).toString('latin1')).toBe('seg-0.wav|seg-1.wav');
    expect(out.durationSeconds).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Step 12 — Provider mapping regression (Pocket sole engine)
// ---------------------------------------------------------------------------

describe('M2: provider mapping regression', () => {
  const delivery = { speed: 1.15, exaggeration: 0.7, cfgWeight: 0.6 };

  it('Pocket safely drops unsupported controls instead of failing', () => {
    const mapped = mapDeliveryToProvider(delivery, 'pocket');
    expect(mapped.speed).toBe(1); // no native speed control → neutral
    expect(mapped.exaggeration).toBeUndefined();
    expect(mapped.cfgWeight).toBeUndefined();
    expect(mapped.ignored).toEqual(['speed', 'exaggeration', 'cfgWeight']);
  });

  it('provider-neutral plan maps identically regardless of extra segment metadata', () => {
    const withNoise = { ...delivery, seed: 42 };
    const mapped = mapDeliveryToProvider(withNoise, 'pocket');
    expect(mapped.speed).toBe(1);
    expect('exaggeration' in mapped).toBe(false);
    expect('cfgWeight' in mapped).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// MP3/mastering limiter regression — alimiter `limit` must stay ≤ 1.0 linear
// (regression found by live M2 acceptance: dBTP passed raw made FFmpeg
// reject the whole filter chain, breaking WAV and MP3 mastering alike)
// ---------------------------------------------------------------------------

describe('M2: mastering limiter filter', () => {
  it('converts dBTP ceilings to linear amplitude within alimiter bounds', () => {
    // -1.0 dBTP → 10^(-1/20) ≈ 0.891 (used to emit the invalid limit=2.0)
    expect(buildLimiterFilter(-1.0)).toMatch(/alimiter=limit=0\.891:attack=0\.1:release=50:level=disabled/);
    // -1.5 dBTP → 10^(-1.5/20) ≈ 0.841
    expect(buildLimiterFilter(-1.5)).toMatch(/alimiter=limit=0\.841/);
  });

  it('never emits an out-of-range limit for any preset ceiling', () => {
    for (const dbtp of [-0.5, -1.0, -1.5, -2.0, -6.0, -20]) {
      const filter = buildLimiterFilter(dbtp);
      const limit = Number(filter.match(/limit=([0-9.]+)/)?.[1]);
      expect(limit).toBeGreaterThan(0);
      expect(limit).toBeLessThanOrEqual(1);
    }
  });
});
