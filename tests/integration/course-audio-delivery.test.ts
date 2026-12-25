/**
 * Regression: course slide audio delivery, end to end.
 *
 * The course-production runner must generate slide audio as the
 * *authenticated* session user (never a pseudo-user like the historical
 * 'course-production' id), store it under a per-user SAFE_KEY-valid key,
 * and persist a signed URL that only the owner can serve through the
 * ownership-checked /api/storage route (other users and anonymous
 * requests get 403).
 *
 * Hermetic: runs against the built-in `mock` engine (explicitly never
 * plan-gated; accepts any profile id; renders real WAV bytes), so no live
 * TTS servers are required.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';

// NOTE: integration tests import the co-located ./helpers (repo convention);
// reaching for ../helpers breaks the vi.hoisted cookie-store export.
import { prisma } from '@/lib/db';
import { assertSafeKey, getStorage } from '@/lib/storage';
import { courseSlideKey } from '@/lib/director/course-runner';
import { synthesizeSpeech } from '@/lib/audio';
import { GET as getProjectRoute, POST as projectsRoute } from '@/app/api/director/course/projects/route';
import { GET as storageRoute } from '@/app/api/storage/route';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';

const SCRIPT =
  '[SLIDE 1] Welcome to the course. This is the first slide of the delivery regression test.\n' +
  '[SLIDE 2] The second slide continues the lesson with more spoken content here.';

function sampleWav(): Buffer {
  return synthesizeSpeech({
    text: 'A sufficiently long sample sentence recorded for the validation tests here.',
    includeDisclosure: false,
  }).buffer;
}

async function createVoiceWithSample(): Promise<string> {
  const res = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name: 'Course Voice', speakerName: 'Jane Doe', language: 'en-US' },
    headers: csrfHeader(),
  });
  expect(res.status).toBe(201);
  const body = await readJson(res);
  const voiceId = (body.profile as { id: string }).id;

  const form = new FormData();
  form.append('file', new Blob([sampleWav()], { type: 'audio/wav' }), 'sample.wav');
  const up = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, {
    method: 'POST',
    form,
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(up.status).toBe(201);
  return voiceId;
}

async function createCourseWithLecture(voiceId: string): Promise<{ courseId: string; lectureId: string }> {
  const createRes = await callRoute(projectsRoute, '/api/director/course/projects', {
    method: 'POST',
    // 'mock' is the built-in synthetic engine — explicitly never plan-gated
    // (development infrastructure), which keeps this test hermetic.
    body: { action: 'create', name: 'Delivery Course', defaults: { voiceId, engine: 'mock' } },
    headers: csrfHeader(),
  });
  expect(createRes.status).toBe(200);
  const created = await readJson(createRes);
  const courseId = (created.project as { id: string }).id;

  const secRes = await callRoute(projectsRoute, '/api/director/course/projects', {
    method: 'POST',
    body: { action: 'add-section', courseId, title: 'Section 1' },
    headers: csrfHeader(),
  });
  expect(secRes.status).toBe(200);
  const sec = await readJson(secRes);
  const sectionId = (sec.section as { id: string }).id;

  const lecRes = await callRoute(projectsRoute, '/api/director/course/projects', {
    method: 'POST',
    body: { action: 'add-lecture', courseId, sectionId, title: 'Lecture 1', script: SCRIPT },
    headers: csrfHeader(),
  });
  expect(lecRes.status).toBe(200);
  const lec = await readJson(lecRes);
  return { courseId, lectureId: (lec.entry as { id: string }).id };
}

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

describe('course slide audio delivery', () => {
  it('accepts the per-user course slide key grammar and rejects escapes', () => {
    const key = courseSlideKey('user-1', 'course-1', 'lecture-1', 3);
    expect(key).toBe('users/user-1/director-courses/course-1/lecture-1/slides/slide-03.wav');
    expect(() => assertSafeKey(key)).not.toThrow();

    // Un-padded slide numbers, traversal, and wrong file types are rejected.
    expect(() => assertSafeKey('users/u/director-courses/c/l/slides/slide-3.wav')).toThrow();
    expect(() => assertSafeKey('users/u/director-courses/../../etc/l/slides/slide-01.wav')).toThrow();
    expect(() => assertSafeKey('users/u/director-courses/c/l/slides/slide-01.wav.exe')).toThrow();
  });

  it('generates slide audio as the real session user and serves it only to the owner', async () => {
    const owner = await registerUser({ email: 'course-owner@test.dev' });
    const ownerUid = (await prisma.user.findUniqueOrThrow({ where: { email: owner.email } })).id;

    const voiceId = await createVoiceWithSample();
    const { courseId, lectureId } = await createCourseWithLecture(voiceId);

    // Build the production queue (analyze → generate → assemble jobs),
    // then run production through the API route — the runner must act as
    // the authenticated session user, not a pseudo-user.
    const built = await callRoute(projectsRoute, '/api/director/course/projects', {
      method: 'POST',
      body: { action: 'build-queue', courseId, mode: 'all' },
      headers: csrfHeader(),
    });
    expect(built.status).toBe(200);
    const builtBody = await readJson(built);
    expect((builtBody.queue as { totalJobs: number }).totalJobs).toBeGreaterThan(0);

    const run = await callRoute(projectsRoute, '/api/director/course/projects', {
      method: 'POST',
      body: { action: 'run-production', courseId },
      headers: csrfHeader(),
    });
    expect(run.status).toBe(200);
    const ran = await readJson(run);
    const queue = ran.queue as {
      failedJobs: number; completedJobs: number; totalJobs: number;
      jobs: Array<{ type: string; status: string; error?: string }>;
    };
    // Surface the runner's own job errors when this fails.
    expect(
      queue.failedJobs,
      `job failures: ${JSON.stringify(queue.jobs.filter((j) => j.error).map((j) => ({ type: j.type, error: j.error })))}`,
    ).toBe(0);
    expect(queue.completedJobs).toBeGreaterThan(0);

    // Slide 1 audio lives under the OWNER's namespace and the SAFE_KEY grammar.
    const expectedKey = courseSlideKey(ownerUid, courseId, lectureId, 1);
    expect(() => assertSafeKey(expectedKey)).not.toThrow();
    expect(await getStorage().exists(expectedKey)).toBe(true);

    // The persisted block points at that key with a signed, per-user URL.
    const getRes = await callRoute(getProjectRoute, `/api/director/course/projects?id=${courseId}`, {});
    expect(getRes.status).toBe(200);
    const got = await readJson(getRes);
    const project = got.project as {
      sections: Array<{ lectures: Array<{ lecture: { blocks: Array<{ audioStatus: string; audioKey?: string; audioUrl?: string; durationSeconds?: number }> } }> }>;
    };
    const block = project.sections[0].lectures[0].lecture.blocks[0];
    expect(block.audioStatus).toBe('ready');
    expect(block.audioKey).toBe(expectedKey);
    expect(block.audioUrl).toContain('/api/storage?');
    expect((block.durationSeconds ?? 0)).toBeGreaterThan(0);

    // Generation + settlement happened against the real owner in the ledger.
    const ledger = await prisma.usageLedger.findMany({
      where: { userId: ownerUid, operation: 'director_generation' },
    });
    expect(ledger.length).toBeGreaterThan(0);
    expect(ledger.every((l) => l.status === 'settled')).toBe(true);

    // Owner serves the audio end to end: real WAV bytes, AI-generated marker.
    const u = new URL(`http://localhost:3000${block.audioUrl}`);
    const ok = await callRoute(storageRoute, `${u.pathname}${u.search}`);
    expect(ok.status).toBe(200);
    const wav = Buffer.from(await ok.arrayBuffer());
    expect(wav.toString('latin1', 0, 4)).toBe('RIFF');
    expect(wav.toString('latin1', 8, 12)).toBe('WAVE');
    expect(ok.headers.get('x-ai-generated')).toBe('true');

    // A different authenticated user gets 403.
    cookieStore.clear();
    await registerUser({ email: 'course-attacker@test.dev' });
    const stolen = await callRoute(storageRoute, `${u.pathname}${u.search}`);
    expect(stolen.status).toBe(403);

    // Anonymous requests get 403 too.
    cookieStore.clear();
    const anon = await callRoute(storageRoute, `${u.pathname}${u.search}`);
    expect(anon.status).toBe(403);
  });
});
