import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { POST as createVoiceRoute, GET as listVoicesRoute } from '@/app/api/voices/route';
import { GET as getVoiceRoute, DELETE as deleteVoiceRoute } from '@/app/api/voices/[id]/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';
import { POST as consentRoute, GET as getConsentRoute } from '@/app/api/voices/[id]/consent/route';
import { synthesizeSpeech } from '@/lib/audio';

function wavBuffer(text = 'A sufficiently long sample sentence recorded for the validation tests here.'): Buffer {
  return synthesizeSpeech({ text, includeDisclosure: false }).buffer;
}

function wavForm(): FormData {
  const form = new FormData();
  form.append('file', new Blob([wavBuffer()], { type: 'audio/wav' }), 'sample.wav');
  return form;
}

async function createVoice(name = 'My Voice', speakerName = 'Jane Doe'): Promise<string> {
  const res = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name, speakerName, description: '', language: 'en-US' },
    headers: csrfHeader(),
  });
  expect(res.status).toBe(201);
  const body = await readJson(res);
  return (body.profile as { id: string }).id;
}

async function loginNewUser(email?: string): Promise<void> {
  await registerUser({ email });
}

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

describe('voice profile API', () => {
  it('requires authentication for creation', async () => {
    const res = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: { name: 'x', speakerName: 'y' },
    });
    expect(res.status).toBe(401);
  });

  it('creates, lists, and fetches a profile', async () => {
    await loginNewUser('voices@test.dev');
    const voiceId = await createVoice('Narration', 'Jane Doe');

    const list = await callRoute(listVoicesRoute, '/api/voices');
    expect(list.status).toBe(200);
    const listBody = await readJson(list);
    expect((listBody.profiles as unknown[]).length).toBe(1);

    const detail = await callRoute(getVoiceRoute, `/api/voices/${voiceId}`, {}, { id: voiceId });
    expect(detail.status).toBe(200);
    const detailBody = await readJson(detail);
    expect((detailBody.profile as { name: string }).name).toBe('Narration');
  });

  it('blocks impersonation-style names', async () => {
    await loginNewUser('block@test.dev');
    const res = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: { name: 'Trump impression', speakerName: 'Donald Trump' },
      headers: csrfHeader(),
    });
    expect(res.status).toBe(422);
    const body = await readJson(res);
    expect((body.error as { code: string }).code).toBe('IMPERSONATION_BLOCKED');
  });

  it('uploads a sample and flips the profile to ready (mock provider)', async () => {
    await loginNewUser('sample@test.dev');
    const voiceId = await createVoice();

    const res = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form: wavForm(), headers: csrfHeader() }, { id: voiceId });
    expect(res.status).toBe(201);
    const body = await readJson(res);
    expect((body.sample as { format: string }).format).toBe('wav');

    const detail = await callRoute(getVoiceRoute, `/api/voices/${voiceId}`, {}, { id: voiceId });
    const detailBody = await readJson(detail);
    expect((detailBody.profile as { sampleCount: number }).sampleCount).toBe(1);
    expect((detailBody.profile as { status: string }).status).toBe('ready');
  });

  it('accepts parameterized MIME types (browser recorder output)', async () => {
    await loginNewUser('mime@test.dev');
    const voiceId = await createVoice();
    // MediaRecorder uploads files whose MIME carries a codec parameter
    // (e.g. `audio/webm;codecs=opus`). Regression: UNSUPPORTED_FORMAT.
    const form = new FormData();
    form.append('file', new Blob([wavBuffer()], { type: 'audio/wav;rate=44100' }), 'sample.wav');
    const res = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form, headers: csrfHeader() }, { id: voiceId });
    expect(res.status).toBe(201);
    const body = await readJson(res);
    expect((body.sample as { format: string }).format).toBe('wav');
  });

  it('rejects unsupported formats', async () => {
    await loginNewUser('fmt@test.dev');
    const voiceId = await createVoice();
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('MZ fake executable')], { type: 'application/octet-stream' }), 'evil.exe');
    const res = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form, headers: csrfHeader() }, { id: voiceId });
    expect(res.status).toBe(400);
    const body = await readJson(res);
    expect((body.error as { code: string }).code).toBe('UNSUPPORTED_FORMAT');
  });

  it('rejects files whose contents do not match their declared format', async () => {
    await loginNewUser('magic@test.dev');
    const voiceId = await createVoice();
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('this is text pretending to be audio'.repeat(10))], { type: 'audio/wav' }), 'fake.wav');
    const res = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form, headers: csrfHeader() }, { id: voiceId });
    expect(res.status).toBe(400);
    const body = await readJson(res);
    expect((body.error as { code: string }).code).toBe('INVALID_AUDIO');
  });

  it('rejects oversized files', async () => {
    await loginNewUser('big@test.dev');
    const voiceId = await createVoice();
    const form = new FormData();
    form.append('file', new Blob([Buffer.alloc(1_200_000, 1)], { type: 'audio/wav' }), 'huge.wav');
    const res = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form, headers: csrfHeader() }, { id: voiceId });
    expect(res.status).toBe(400);
    const body = await readJson(res);
    expect((body.error as { code: string }).code).toBe('FILE_TOO_LARGE');
  });

  it('records consent and requires the agreement flag', async () => {
    await loginNewUser('consent@test.dev');
    const voiceId = await createVoice();

    const bad = await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
      method: 'POST',
      body: { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker.', agreed: false },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(bad.status).toBe(400);

    const good = await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
      method: 'POST',
      body: { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker and I authorize this voice.', agreed: true },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(good.status).toBe(201);

    const getConsent = await callRoute(getConsentRoute, `/api/voices/${voiceId}/consent`, {}, { id: voiceId });
    const consentBody = await readJson(getConsent);
    expect((consentBody.consent as { authorizationType: string }).authorizationType).toBe('SELF');
  });

  it('deletes a profile', async () => {
    await loginNewUser('del@test.dev');
    const voiceId = await createVoice();

    const res = await callRoute(deleteVoiceRoute, `/api/voices/${voiceId}`, { method: 'DELETE', headers: csrfHeader() }, { id: voiceId });
    expect(res.status).toBe(204);

    const detail = await callRoute(getVoiceRoute, `/api/voices/${voiceId}`, {}, { id: voiceId });
    expect(detail.status).toBe(404);
  });
});
