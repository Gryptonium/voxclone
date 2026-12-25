import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { GET as getVoiceRoute } from '@/app/api/voices/[id]/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';
import { POST as consentRoute } from '@/app/api/voices/[id]/consent/route';
import { POST as generateRoute } from '@/app/api/voices/[id]/generate/route';
import { GET as getGenerationRoute } from '@/app/api/generations/[id]/route';
import { GET as generationAudioRoute } from '@/app/api/generations/[id]/audio/route';
import { GET as storageRoute } from '@/app/api/storage/route';
import { POST as abuseRoute } from '@/app/api/abuse/route';
import { synthesizeSpeech } from '@/lib/audio';
import { getStorage } from '@/lib/storage';
import { prisma } from '@/lib/db';

function wavForm(text = 'A sufficiently long sample sentence for the security tests.'): FormData {
  const form = new FormData();
  form.append('file', new Blob([synthesizeSpeech({ text, includeDisclosure: false }).buffer], { type: 'audio/wav' }), 'sample.wav');
  return form;
}

async function setupUser(email: string): Promise<string> {
  await registerUser({ email });
  const create = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name: `${email} voice`, speakerName: 'Jane Doe' },
    headers: csrfHeader(),
  });
  const body = await readJson(create);
  const voiceId = (body.profile as { id: string }).id;
  await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form: wavForm(), headers: csrfHeader() }, { id: voiceId });
  await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
    method: 'POST',
    body: { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker for this test.', agreed: true },
    headers: csrfHeader(),
  }, { id: voiceId });
  const gen = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
    method: 'POST',
    body: { voiceProfileId: voiceId, text: 'A generated file for the security test suite.' },
    headers: csrfHeader(),
  }, { id: voiceId });
  const genBody = await readJson(gen);
  return (genBody.generation as { id: string }).id;
}

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

describe('cross-user authorization (IDOR prevention)', () => {
  it('prevents one user from accessing another user’s resources', async () => {
    // User A sets everything up.
    const generationId = await setupUser('owner@test.dev');
    const ownerProfile = await prisma.voiceProfile.findFirstOrThrow({ where: { user: { email: 'owner@test.dev' } } });
    const ownerUserId = (await prisma.user.findUniqueOrThrow({ where: { email: 'owner@test.dev' } })).id;

    // User B logs in.
    await registerUser({ email: 'intruder@test.dev' });

    const profileRes = await callRoute(getVoiceRoute, `/api/voices/${ownerProfile.id}`, {}, { id: ownerProfile.id });
    expect(profileRes.status).toBe(404);

    const genRes = await callRoute(getGenerationRoute, `/api/generations/${generationId}`, {}, { id: generationId });
    expect(genRes.status).toBe(404);

    const audioRes = await callRoute(generationAudioRoute, `/api/generations/${generationId}/audio`, {}, { id: generationId });
    expect(audioRes.status).toBe(404);

    const upload = await callRoute(uploadSampleRoute, `/api/voices/${ownerProfile.id}/samples`, { method: 'POST', form: wavForm(), headers: csrfHeader() }, { id: ownerProfile.id });
    expect(upload.status).toBe(404);

    const generate = await callRoute(generateRoute, `/api/voices/${ownerProfile.id}/generate`, {
      method: 'POST',
      body: { voiceProfileId: ownerProfile.id, text: 'You should not be able to use my voice.' },
      headers: csrfHeader(),
    }, { id: ownerProfile.id });
    expect(generate.status).toBe(404);

    // Even with a valid signed URL, the storage route requires the session
    // user to match the signed user id.
    const { buildSignedUrl } = await import('@/lib/signed-url');
    const key = `users/${ownerUserId}/generations/${generationId}.wav`;
    const url = buildSignedUrl('/api/storage', key, ownerUserId, 300);
    const u = new URL(`http://localhost:3000${url}`);
    const stolen = await callRoute(storageRoute, `${u.pathname}${u.search}`);
    expect(stolen.status).toBe(403);
  });
});

describe('signed audio delivery', () => {
  it('rejects unsigned and expired audio requests', async () => {
    await registerUser({ email: 'signed@test.dev' });
    const bare = await callRoute(storageRoute, '/api/storage?k=users/x/generations/a.wav&uid=x&exp=9999999999&sig=deadbeef');
    expect(bare.status).toBe(403);

    const { buildSignedUrl } = await import('@/lib/signed-url');
    const expired = buildSignedUrl('/api/storage', 'users/x/generations/a.wav', 'x', -30);
    const u = new URL(`http://localhost:3000${expired}`);
    const res = await callRoute(storageRoute, `${u.pathname}${u.search}`);
    expect(res.status).toBe(403);
  });
});

describe('deletion cleanup', () => {
  it('removes stored audio when a profile is deleted', async () => {
    await registerUser({ email: 'cleanup@test.dev' });
    const create = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: { name: 'Cleanup', speakerName: 'Jane Doe' },
      headers: csrfHeader(),
    });
    const body = await readJson(create);
    const voiceId = (body.profile as { id: string }).id;
    await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form: wavForm(), headers: csrfHeader() }, { id: voiceId });

    const sample = await prisma.voiceSample.findFirstOrThrow({ where: { voiceProfileId: voiceId } });
    expect(await getStorage().exists(sample.storageKey)).toBe(true);

    const { DELETE: deleteVoiceRoute } = await import('@/app/api/voices/[id]/route');
    const del = await callRoute(deleteVoiceRoute, `/api/voices/${voiceId}`, { method: 'DELETE', headers: csrfHeader() }, { id: voiceId });
    expect(del.status).toBe(204);

    expect(await getStorage().exists(sample.storageKey)).toBe(false);
    const samplesLeft = await prisma.voiceSample.count({ where: { voiceProfileId: voiceId } });
    expect(samplesLeft).toBe(1); // soft-deleted row retained for audit
    const activeSamples = await prisma.voiceSample.count({ where: { voiceProfileId: voiceId, deletedAt: null } });
    expect(activeSamples).toBe(0);
  });
});

describe('abuse reporting', () => {
  it('accepts anonymous reports with an email', async () => {
    const res = await callRoute(abuseRoute, '/api/abuse', {
      method: 'POST',
      body: { reason: 'impersonation', email: 'reporter@example.com', details: 'A profile cloned my voice.' },
    });
    expect(res.status).toBe(201);
    const count = await prisma.abuseReport.count();
    expect(count).toBe(1);
  });

  it('requires a contact email for anonymous reports', async () => {
    const res = await callRoute(abuseRoute, '/api/abuse', {
      method: 'POST',
      body: { reason: 'misleading_content', details: 'No email provided.' },
    });
    expect(res.status).toBe(400);
  });

  it('rate limits abuse reports per IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await callRoute(abuseRoute, '/api/abuse', {
        method: 'POST',
        body: { reason: 'other', email: `r${i}@example.com`, details: 'Repeated report for rate limiting.' },
      });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });
});

async function buildReadyVoice(): Promise<string> {
  const create = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name: 'RL', speakerName: 'Jane Doe' },
    headers: csrfHeader(),
  });
  const body = await readJson(create);
  const voiceId = (body.profile as { id: string }).id;
  await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form: wavForm(), headers: csrfHeader() }, { id: voiceId });
  await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
    method: 'POST',
    body: { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker for this test.', agreed: true },
    headers: csrfHeader(),
  }, { id: voiceId });
  return voiceId;
}

describe('generation rate limiting', () => {
  it('limits generations per hour and records usage', async () => {
    const { email } = await registerUser({ email: 'ratelimit@test.dev' });
    const voiceId = await buildReadyVoice();

    let blocked = false;
    for (let i = 0; i < 21; i++) {
      const res = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
        method: 'POST',
        body: { voiceProfileId: voiceId, text: `Generation number ${i} for the hourly rate limit test.` },
        headers: csrfHeader(),
      }, { id: voiceId });
      if (res.status === 429) {
        blocked = true;
        break;
      }
      expect(res.status).toBe(202);
    }
    expect(blocked).toBe(true);

    // Generation is asynchronous: wait for the queued jobs to settle so usage
    // (tracked on completion) reflects all 20 successful submissions.
    const drainDeadline = Date.now() + 10_000;
    while (Date.now() < drainDeadline) {
      const processing = await prisma.speechGeneration.count({ where: { status: 'processing' } });
      if (processing === 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const usage = await prisma.usageRecord.findUnique({
      where: { userId_period: { userId: (await prisma.user.findUniqueOrThrow({ where: { email } })).id, period: new Date().toISOString().slice(0, 7) } },
    });
    expect(usage?.generations).toBeGreaterThanOrEqual(20);
    expect((usage?.audioSeconds ?? 0)).toBeGreaterThan(0);
    expect((usage?.storageBytes ?? 0)).toBeGreaterThan(0);
  });

  it('does not rate limit administrators', async () => {
    await registerUser({ email: 'admin@test.dev' });
    await prisma.user.update({ where: { email: 'admin@test.dev' }, data: { role: 'admin' } });
    const voiceId = await buildReadyVoice();

    // The hourly cap is 20; an administrator sails past it untouched.
    for (let i = 0; i < 21; i++) {
      const res = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
        method: 'POST',
        body: { voiceProfileId: voiceId, text: `Admin generation ${i} for the exemption test.` },
        headers: csrfHeader(),
      }, { id: voiceId });
      expect(res.status).toBe(202);
    }
  });
});
