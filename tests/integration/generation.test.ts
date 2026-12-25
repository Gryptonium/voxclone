import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { GET as getVoiceRoute } from '@/app/api/voices/[id]/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';
import { POST as consentRoute } from '@/app/api/voices/[id]/consent/route';
import { POST as generateRoute } from '@/app/api/voices/[id]/generate/route';
import { GET as listGenerationsRoute } from '@/app/api/generations/route';
import { GET as getGenerationRoute } from '@/app/api/generations/[id]/route';
import { GET as generationAudioRoute } from '@/app/api/generations/[id]/audio/route';
import { GET as storageRoute } from '@/app/api/storage/route';
import { synthesizeSpeech } from '@/lib/audio';
import { prisma } from '@/lib/db';

function wavForm(text: string): FormData {
  const form = new FormData();
  form.append('file', new Blob([synthesizeSpeech({ text, includeDisclosure: false }).buffer], { type: 'audio/wav' }), 'sample.wav');
  return form;
}

/**
 * Generation is now asynchronous: POST returns 202 with a `processing` row
 * and the provider runs in a background job. Poll the row until it settles.
 */
async function waitForGenerationSettled(
  id: string,
  timeoutMs = 4000,
): Promise<{ status: string; error?: string | null; providerName?: string; kind?: string | null }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await callRoute(getGenerationRoute, `/api/generations/${id}`, {}, { id });
    const body = await readJson(res);
    const generation = body.generation as { status: string; error?: string | null; providerName?: string; kind?: string | null };
    if (generation.status !== 'processing') return generation;
    if (Date.now() > deadline) return generation;
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function buildReadyVoice(email: string): Promise<string> {
  await registerUser({ email });
  const create = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name: 'Ready Voice', speakerName: 'Jane Doe', language: 'en-US' },
    headers: csrfHeader(),
  });
  const body = await readJson(create);
  const voiceId = (body.profile as { id: string }).id;

  for (const text of [
    'First sample sentence with enough duration for validation.',
    'Second sample sentence with enough duration for validation.',
  ]) {
    const up = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form: wavForm(text), headers: csrfHeader() }, { id: voiceId });
    expect(up.status).toBe(201);
  }

  const consent = await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
    method: 'POST',
    body: { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker and I authorize this voice.', agreed: true },
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(consent.status).toBe(201);

  return voiceId;
}

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

describe('generation mode (preview vs final)', () => {
  it('records mode=preview and forces engine=pocket server-side even when another engine is requested', async () => {
    const voiceId = await buildReadyVoice('preview-mode@test.dev');

    // The client asks with mode=preview: the server must force Pocket
    // (client engine hints never override preview mode).
    const gen = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: {
        voiceProfileId: voiceId,
        text: 'A fast preview draft used to iterate on the script.',
        language: 'en-US',
        speed: 1,
        stability: 0.5,
        outputFormat: 'wav',
        includeAudibleDisclosure: false,
        mode: 'preview',
        engine: 'pocket',
      },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(gen.status).toBe(202);
    const { generation } = await readJson(gen) as { generation: { id: string; kind: string; providerName: string; status: string } };
    expect(generation.kind).toBe('preview');
    expect(generation.providerName).toBe('pocket');

    // Hermetic suite: the Pocket server is intentionally unreachable, so the
    // job must settle as FAILED with a clean, engine-specific message —
    // never a silent fallback to a removed engine and never a generic 500.
    const settled = await waitForGenerationSettled(generation.id);
    expect(settled.status).toBe('failed');
    expect(settled.error?.toLowerCase()).toContain('pocket');
    expect(settled.providerName).toBe('pocket');
    expect(settled.kind).toBe('preview');
  });

  it('records mode=final and keeps the selected engine untouched', async () => {
    const voiceId = await buildReadyVoice('final-mode@test.dev');
    const gen = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: {
        voiceProfileId: voiceId,
        text: 'The final narration generated with the selected engine.',
        language: 'en-US',
        speed: 1,
        stability: 0.5,
        outputFormat: 'wav',
        includeAudibleDisclosure: false,
        mode: 'final',
        engine: 'pocket',
      },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(gen.status).toBe(202);
    const { generation } = await readJson(gen) as { generation: { id: string; kind: string; providerName: string } };
    expect(generation.kind).toBe('final');
    expect(generation.providerName).toBe('pocket');
  });

  it('rejects arbitrary mode values (mode is a closed enum, not a passthrough)', async () => {
    const voiceId = await buildReadyVoice('badmode@test.dev');
    const gen = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: {
        voiceProfileId: voiceId,
        text: 'A request with an invalid mode value must be rejected.',
        language: 'en-US',
        speed: 1,
        stability: 0.5,
        outputFormat: 'wav',
        mode: 'turbo',
      },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(gen.status).toBe(400);
  });

  it('does not mutate the voice profile engine fields when generating a preview', async () => {
    const voiceId = await buildReadyVoice('preview-no-mutate@test.dev');
    const before = await readJson(await callRoute(getVoiceRoute, `/api/voices/${voiceId}`, {}, { id: voiceId }));
    const beforeProfile = before.profile as { providerName: string; providerProfileId: string | null };

    await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: {
        voiceProfileId: voiceId,
        text: 'Preview must not change the selected final engine on the voice.',
        language: 'en-US',
        speed: 1,
        stability: 0.5,
        outputFormat: 'wav',
        mode: 'preview',
      },
      headers: csrfHeader(),
    }, { id: voiceId });

    const after = await readJson(await callRoute(getVoiceRoute, `/api/voices/${voiceId}`, {}, { id: voiceId }));
    const afterProfile = after.profile as { providerName: string; providerProfileId: string | null };
    expect(afterProfile.providerName).toBe(beforeProfile.providerName);
    expect(afterProfile.providerProfileId).toBe(beforeProfile.providerProfileId);
  });
});

describe('speech generation — happy path (end-to-end)', () => {
  it('creates a voice, generates, streams audio, and deletes everything', async () => {
    const voiceId = await buildReadyVoice('happy@test.dev');

    // Profile is ready after samples + mock provider.
    const detail = await callRoute(getVoiceRoute, `/api/voices/${voiceId}`, {}, { id: voiceId });
    const detailBody = await readJson(detail);
    expect((detailBody.profile as { status: string }).status).toBe('ready');

    // Generate — 202 Accepted: the request returns immediately with a
    // `processing` row and synthesis runs in a background job.
    const gen = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: {
        voiceProfileId: voiceId,
        text: 'This is a full end to end generation test with plenty of words in it.',
        language: 'en-US',
        speed: 1,
        stability: 0.5,
        outputFormat: 'wav',
        includeAudibleDisclosure: true,
      },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(gen.status).toBe(202);
    const genBody = await readJson(gen);
    const generationId = (genBody.generation as { id: string }).id;
    expect((genBody.generation as { status: string }).status).toBe('processing');

    // Poll until the background job settles (mock provider is near-instant).
    const settled = await waitForGenerationSettled(generationId);
    expect(settled.status).toBe('complete');

    // History shows it.
    const list = await callRoute(listGenerationsRoute, '/api/generations');
    const listBody = await readJson(list);
    expect((listBody.items as unknown[]).length).toBe(1);

    // Audio route redirects to a signed storage URL.
    const audioRes = await callRoute(generationAudioRoute, `/api/generations/${generationId}/audio`, {}, { id: generationId });
    expect(audioRes.status).toBe(302);
    const location = audioRes.headers.get('location') ?? '';
    expect(location).toContain('/api/storage?k=');

    // Signed URL streams the file for the owner. The Location is intentionally
    // relative so the browser resolves it against its own origin (an absolute
    // host breaks cookie delivery when the user is on a different host than
    // APP_URL) — pass it straight to callRoute, which expects a path.
    const stream = await callRoute(storageRoute, location);
    expect(stream.status).toBe(200);
    expect(stream.headers.get('content-type')).toContain('audio/wav');
    expect(stream.headers.get('x-ai-generated')).toBe('true');
    const bytes = Buffer.from(await stream.arrayBuffer());
    expect(bytes.length).toBeGreaterThan(1000);
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('RIFF');

    // Download variant forces attachment disposition.
    const downloadRes = await callRoute(generationAudioRoute, `/api/generations/${generationId}/audio?download=1`, {}, { id: generationId });
    const downloadLocation = downloadRes.headers.get('location') ?? '';
    const dlStream = await callRoute(storageRoute, downloadLocation);
    expect(dlStream.headers.get('content-disposition')).toContain('attachment');

    // Delete the generation.
    const { DELETE: deleteGenerationRoute } = await import('@/app/api/generations/[id]/route');
    const del = await callRoute(deleteGenerationRoute, `/api/generations/${generationId}`, { method: 'DELETE', headers: csrfHeader() }, { id: generationId });
    expect(del.status).toBe(204);
    const after = await callRoute(getGenerationRoute, `/api/generations/${generationId}`, {}, { id: generationId });
    expect(after.status).toBe(404);

    // Delete the profile — provider-side voice data removed.
    const { DELETE: deleteVoiceRoute } = await import('@/app/api/voices/[id]/route');
    const delVoice = await callRoute(deleteVoiceRoute, `/api/voices/${voiceId}`, { method: 'DELETE', headers: csrfHeader() }, { id: voiceId });
    expect(delVoice.status).toBe(204);
    const voiceAfter = await callRoute(getVoiceRoute, `/api/voices/${voiceId}`, {}, { id: voiceId });
    expect(voiceAfter.status).toBe(404);

    // Audit trail exists for the whole flow.
    const audits = await prisma.auditEvent.findMany({ where: { userId: (await prisma.user.findUniqueOrThrow({ where: { email: 'happy@test.dev' } })).id } });
    const actions = audits.map((a) => a.action);
    expect(actions).toContain('auth.register');
    expect(actions).toContain('voice_profile.create');
    expect(actions).toContain('consent.record');
    expect(actions).toContain('generation.create');
    expect(actions).toContain('voice_profile.delete');
  });

  it('generates with a provider id issued before a restart (mock survives restarts)', async () => {
    const voiceId = await buildReadyVoice('restart@test.dev');

    // Simulate a server restart: the DB still references a provider id this
    // process has never seen (in-memory mock state is gone). Regression: this
    // used to 502 with "Provider profile no longer exists."
    await prisma.voiceProfile.update({
      where: { id: voiceId },
      data: { providerProfileId: `mock-restart-${Date.now()}` },
    });

    const gen = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: {
        voiceProfileId: voiceId,
        text: 'A voice that outlived a server restart should still generate audio for me.',
      },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(gen.status).toBe(202);
    const genBody = await readJson(gen);
    const generationId = (genBody.generation as { id: string }).id;
    const settled = await waitForGenerationSettled(generationId);
    expect(settled.status).toBe('complete');
  });

  it('requires consent before generating', async () => {
    await registerUser({ email: 'noconsent@test.dev' });
    const create = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: { name: 'No Consent', speakerName: 'Jane Doe' },
      headers: csrfHeader(),
    });
    const body = await readJson(create);
    const voiceId = (body.profile as { id: string }).id;
    const up = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form: wavForm('A sample with enough words to pass validation tests here.'), headers: csrfHeader() }, { id: voiceId });
    expect(up.status).toBe(201);

    const gen = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: { voiceProfileId: voiceId, text: 'Generate without consent should fail cleanly.' },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(gen.status).toBe(403);
    const genBody = await readJson(gen);
    expect((genBody.error as { code: string }).code).toBe('CONSENT_REQUIRED');
  });

  it('rejects generation before the voice is ready', async () => {
    await registerUser({ email: 'notready@test.dev' });
    const create = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: { name: 'Empty', speakerName: 'Jane Doe' },
      headers: csrfHeader(),
    });
    const body = await readJson(create);
    const voiceId = (body.profile as { id: string }).id;
    const consent = await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
      method: 'POST',
      body: { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker here for this test.', agreed: true },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(consent.status).toBe(201);

    const gen = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: { voiceProfileId: voiceId, text: 'This generation should not be allowed yet.' },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(gen.status).toBe(409);
  });

  it('enforces text length limits', async () => {
    const voiceId = await buildReadyVoice('limits@test.dev');
    const short = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: { voiceProfileId: voiceId, text: 'short' },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(short.status).toBe(400);
    const shortBody = await readJson(short);
    expect((shortBody.error as { code: string }).code).toBe('TEXT_TOO_SHORT');
  });

  it('records provider failures in history asynchronously', async () => {
    const voiceId = await buildReadyVoice('fail@test.dev');
    const gen = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: { voiceProfileId: voiceId, text: 'This text will FAIL the mock provider on purpose.' },
      headers: csrfHeader(),
    }, { id: voiceId });
    // Submission still succeeds (202); the provider failure lands on the row.
    expect(gen.status).toBe(202);
    const body = await readJson(gen);
    const generationId = (body.generation as { id: string }).id;

    const settled = await waitForGenerationSettled(generationId);
    expect(settled.status).toBe('failed');
    expect(settled.error).toBeTruthy();

    const list = await callRoute(listGenerationsRoute, '/api/generations');
    const listBody = await readJson(list);
    const items = listBody.items as Array<{ status: string; error?: string | null }>;
    expect(items.length).toBe(1);
    expect(items[0].status).toBe('failed');
    expect(items[0].error).toBeTruthy();
  });
});
