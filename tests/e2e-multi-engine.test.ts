/**
 * REAL end-to-end verification — runs against the live local Pocket TTS
 * server (127.0.0.1:8010).
 *
 * v1.2.0 Pocket-only consolidation: Chatterbox and OBI are no longer part of
 * VoxClone. This file intentionally leaves them DOWN (they are not started
 * for the app anymore) and proves the app works end-to-end without them:
 * every generation path terminates at Pocket TTS and no route can select a
 * removed engine.
 *
 * Requires the Pocket server to be running. Skips (does not fail) when the
 * engine is unreachable so the suite stays useful in CI/offline environments.
 *
 * Exercises the REAL code path: app routes → provider adapter → HTTP server
 * → audio on disk. This is the "actual audio generation" proof.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './integration/helpers';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';
import { POST as consentRoute } from '@/app/api/voices/[id]/consent/route';
import { POST as generateRoute } from '@/app/api/voices/[id]/generate/route';
import { GET as getGenerationRoute } from '@/app/api/generations/[id]/route';
import { GET as generationAudioRoute } from '@/app/api/generations/[id]/audio/route';
import { GET as storageRoute } from '@/app/api/storage/route';
import { GET as enginesRoute } from '@/app/api/provider/engines/route';
import { synthesizeSpeech } from '@/lib/audio';
import { parseWavInfo } from '@/lib/audio';
import { prisma } from '@/lib/db';

const TEXT = 'Artificial intelligence is changing the way cybersecurity professionals analyze and respond to threats.';

// This file opts INTO the live engine: setup-env.ts points the engine at a
// dead port to keep the rest of the suite hermetic. vi.hoisted runs before
// the hoisted static imports — before setup-env.ts flips envs and before any
// src module parses them — so the live URL is what env.ts actually reads.
// Chatterbox is deliberately NOT pointed anywhere: it must not be required.
const liveUrls = vi.hoisted(() => {
  process.env.POCKET_BASE_URL = 'http://127.0.0.1:8010';
});
void liveUrls;

async function engineUp(base: string): Promise<boolean> {
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

const pocketUp = await engineUp('http://127.0.0.1:8010');

function wavForm(text: string): FormData {
  const form = new FormData();
  const wav = synthesizeSpeech({ text, includeDisclosure: false }).buffer;
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'sample.wav');
  return form;
}

const LONG_SAMPLE_TEXT =
  'Welcome to this comprehensive training session on modern cybersecurity practices. ' +
  'Over the next several minutes we will explore the fundamental principles that guide ' +
  'defensive security operations, and how professionals build resilient systems.';

async function buildReadyVoice(email: string): Promise<string> {
  await registerUser({ email });
  const create = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name: 'PocketOnly Voice', speakerName: 'PocketOnly Speaker', language: 'en-US' },
    headers: csrfHeader(),
  });
  const createBody = await readJson(create);
  const profile = (createBody.profile as { id: string });
  if (!profile) throw new Error(`voice create failed: ${JSON.stringify(createBody).slice(0, 300)}`);
  const voiceId = profile.id;

  const upload = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, {
    method: 'POST',
    form: wavForm(LONG_SAMPLE_TEXT),
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(upload.status).toBe(201);

  const consent = await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
    method: 'POST',
    body: { speakerName: 'PocketOnly Speaker', authorizationType: 'SELF', declaration: 'I am the speaker and I authorize this voice.', agreed: true },
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(consent.status).toBe(201);
  await prisma.voiceProfile.update({ where: { id: voiceId }, data: { status: 'ready' } });
  return voiceId;
}

/** Submit a generation and poll until it settles. */
async function generateAndPoll(
  voiceId: string,
  engine: string | undefined,
  timeoutMs = 300_000,
  mode: 'preview' | 'final' = 'final',
) {
  const submit = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
    method: 'POST',
    body: {
      voiceProfileId: voiceId,
      text: TEXT,
      language: 'en-US',
      speed: 1,
      stability: 0.5,
      outputFormat: 'wav',
      mode,
      ...(engine ? { engine } : {}),
      quality: 'fast',
    },
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(submit.status).toBe(202);
  const { generation } = await readJson(submit) as { generation: { id: string; kind?: string; providerName?: string } };
  expect(generation.kind ?? 'final').toBe(mode);

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await callRoute(getGenerationRoute, `/api/generations/${generation.id}`, {}, { id: generation.id });
    const body = await readJson(res) as { generation: { status: string; error?: string | null; providerName?: string; kind?: string | null } };
    if (body.generation.status !== 'processing') return { id: generation.id, ...body.generation };
    if (Date.now() > deadline) throw new Error('generation timed out');
    await new Promise((r) => setTimeout(r, 250));
  }
}

beforeEach(async () => {
  await resetDb();
  cookieStore.clear();
});

describe('E2E: Pocket-only generation (live engine)', () => {
  it('the engines endpoint lists ONLY Pocket TTS — Chatterbox/OBI are gone (points 8, 9)', async () => {
    await registerUser({ email: 'engines@test.local' });
    const res = await callRoute(enginesRoute, '/api/provider/engines');
    const body = await readJson(res) as { engines: Array<{ id: string; ok: boolean }> };
    const ids = body.engines.map((e) => e.id);
    expect(ids).toEqual(['pocket']);
    expect(ids).not.toContain('chatterbox');
    expect(ids).not.toContain('obi');
    if (pocketUp) {
      const pocket = body.engines.find((e) => e.id === 'pocket');
      expect(pocket!.ok).toBe(true);
    }
  });

  it('no generation route can select Chatterbox or OBI — rejected with 400 (points 10, 11)', async () => {
    if (!pocketUp) return; // schema rejection does not need the engine
    const voiceId = await buildReadyVoice('reject-legacy@test.local');
    for (const removed of ['chatterbox', 'obi']) {
      const res = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
        method: 'POST',
        body: {
          voiceProfileId: voiceId,
          text: 'A removed engine must never execute.',
          language: 'en-US',
          speed: 1,
          stability: 0.5,
          outputFormat: 'wav',
          mode: 'final',
          engine: removed,
        },
        headers: csrfHeader(),
      }, { id: voiceId });
      expect(res.status).toBe(400);
    }
  });

  it.runIf(pocketUp)('TEST A: Studio → Pocket → generate → valid 16-bit WAV audio (point 3)', async () => {
    const voiceId = await buildReadyVoice('pocket-e2e@test.local');
    const result = await generateAndPoll(voiceId, 'pocket');
    expect(result.status).toBe('complete');
    expect(result.error ?? '').toBe('');
    expect(result.providerName).toBe('pocket');

    // Fetch the actual audio (302 → signed storage URL) and verify the WAV.
    const audioRes = await callRoute(generationAudioRoute, `/api/generations/${result.id}/audio`, {}, { id: result.id });
    expect(audioRes.status).toBe(302);
    const location = audioRes.headers.get('location') ?? '';
    const stream = await callRoute(storageRoute, location);
    expect(stream.status).toBe(200);
    const buf = Buffer.from(await stream.arrayBuffer());
    const info = parseWavInfo(buf); // throws unless valid PCM WAV
    expect(info.sampleRate).toBe(24000);
    expect(info.channels).toBe(1);
    expect(info.durationSeconds).toBeGreaterThan(2);
    expect(info.durationSeconds).toBeLessThan(30);
  }, 320_000);

  it.runIf(pocketUp)('TEST A2: preview AND final both execute on Pocket (points 4, 5)', async () => {
    const voiceId = await buildReadyVoice('preview-e2e@test.local');
    const before = await prisma.voiceProfile.findUnique({ where: { id: voiceId } });

    // Preview routes to Pocket.
    const preview = await generateAndPoll(voiceId, 'pocket', 300_000, 'preview');
    expect(preview.status).toBe('complete');
    expect(preview.providerName).toBe('pocket');
    expect(preview.kind).toBe('preview');

    // The voice profile's default-engine fields must be untouched by the
    // preview (its Pocket registration lives in providerData instead).
    const afterPreview = await prisma.voiceProfile.findUnique({ where: { id: voiceId } });
    expect(afterPreview?.providerName).toBe(before?.providerName);
    expect(afterPreview?.providerProfileId).toBe(before?.providerProfileId);

    // Final on the sole engine also runs on Pocket.
    const final = await generateAndPoll(voiceId, 'pocket');
    expect(final.status).toBe('complete');
    expect(final.providerName).toBe('pocket');
    expect(final.kind).toBe('final');

    // Both artifacts exist independently with correct metadata.
    const previewRow = await prisma.speechGeneration.findUnique({ where: { id: preview.id } });
    const finalRow = await prisma.speechGeneration.findUnique({ where: { id: final.id } });
    expect(previewRow?.providerName).toBe('pocket');
    expect(previewRow?.kind).toBe('preview');
    expect(finalRow?.providerName).toBe('pocket');
    expect(finalRow?.kind).toBe('final');
  }, 640_000);

  it('per-engine health reporting stays honest (point 15)', async () => {
    await registerUser({ email: 'isolation@test.local' });
    const res = await callRoute(enginesRoute, '/api/provider/engines');
    const body = await readJson(res) as { engines: Array<{ id: string; ok: boolean; detail: string | null }> };
    expect(body.engines.length).toBe(1); // Pocket only
    for (const engine of body.engines) {
      expect(typeof engine.ok).toBe('boolean');
    }
  });
});
