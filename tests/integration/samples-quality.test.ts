import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { writeWavPcm } from '@/lib/audio';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';
import { GET as getVoiceRoute } from '@/app/api/voices/[id]/route';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

/** 6-second near-silent 16-bit PCM WAV (passes the 5s minimum, but is below
 *  the 8s "very short" recommendation so a quality warning fires). */
const shortWav = writeWavPcm({
  sampleRate: 8000,
  channels: 1,
  pcm16: Buffer.alloc(8000 * 6 * 2, 0),
});

async function createProfile(): Promise<string> {
  await registerUser();
  const res = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    headers: csrfHeader(),
    body: { name: 'Quality Test Voice', speakerName: 'Test Speaker', description: '', language: 'en-US' },
  });
  const body = await readJson(res);
  return body.profile.id as string;
}

describe('sample quality warnings', () => {
  it('returns the quality report on upload and persists it on the sample', async () => {
    const profileId = await createProfile();

    const form = new FormData();
    form.append('file', new Blob([shortWav], { type: 'audio/wav' }), 'short-sample.wav');
    const uploadRes = await callRoute(
      uploadSampleRoute,
      `/api/voices/${profileId}/samples`,
      { method: 'POST', headers: csrfHeader(), form },
      { id: profileId }
    );
    expect(uploadRes.status).toBe(201);
    const uploadBody = await readJson(uploadRes);
    expect(uploadBody.quality.warnings.some((w: string) => w.includes('Very short'))).toBe(true);

    // The stored sample carries the same warnings for later display.
    const getRes = await callRoute(getVoiceRoute, `/api/voices/${profileId}`, {}, { id: profileId });
    const getBody = await readJson(getRes);
    const sample = getBody.profile.samples[0];
    expect(sample.qualityWarnings).toContain('Very short');
  });

  it('does not flag a sample long enough to pass the recommendation', async () => {
    const profileId = await createProfile();
    const tenSeconds = writeWavPcm({ sampleRate: 8000, channels: 1, pcm16: Buffer.alloc(8000 * 10 * 2, 0) });
    const form = new FormData();
    form.append('file', new Blob([tenSeconds], { type: 'audio/wav' }), 'ok-sample.wav');
    const uploadRes = await callRoute(
      uploadSampleRoute,
      `/api/voices/${profileId}/samples`,
      { method: 'POST', headers: csrfHeader(), form },
      { id: profileId }
    );
    expect(uploadRes.status).toBe(201);
    const uploadBody = await readJson(uploadRes);
    expect(uploadBody.quality.warnings.some((w: string) => w.includes('Very short'))).toBe(false);
  });
});
