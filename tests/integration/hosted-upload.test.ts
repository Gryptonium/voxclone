import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { sqliteD1 } from '../d1-sqlite';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';
import { POST as consentRoute } from '@/app/api/voices/[id]/consent/route';
import { POST as generateRoute } from '@/app/api/voices/[id]/generate/route';
import { POST as claimRoute } from '@/app/api/internal/jobs/claim/route';
import { POST as completeRoute } from '@/app/api/internal/jobs/complete/route';
import { POST as failRoute } from '@/app/api/internal/jobs/fail/route';
import { prisma } from '@/lib/db';
import { getStorage } from '@/lib/storage';
import { validateSampleForJob, type SampleValidationPayload } from '@/lib/services/sample-validation';

// M19b Task 10 — uploads on the hosted site. The Worker stores the raw file
// as a `pending` sample and queues a sample_validation job; a generation
// node runs the real checks and reports a verdict through the internal jobs
// API. Routes, settlement and storage are real; the runtime is reported as
// hosted and the queue lives in a SQLite-backed D1 fake.

const TOKEN = vi.hoisted(() => {
  const token = 'test-node-token-0123456789abcdefghijklmnop';
  process.env.GENERATION_NODE_TOKEN = token;
  return token;
});

const cf = vi.hoisted(() => ({ db: undefined as unknown, hosted: true }));

vi.mock('@/lib/runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/runtime')>();
  // Only the hosted/Node verdict changes: Prisma and storage stay on the
  // Node test database and local disk.
  return { ...actual, isHostedRuntime: () => cf.hosted };
});

// The hosted runtime refuses the mock provider by name; these tests still use
// its audio, so the registry is bypassed.
vi.mock('@/lib/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/providers')>();
  const { MockVoiceProvider } = await import('@/lib/providers/mock');
  const mock = new MockVoiceProvider();
  return { ...actual, getProvider: () => mock, getProviderForEngine: () => mock };
});

vi.mock('@/lib/job-queue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/job-queue')>();
  return { ...actual, jobQueueDb: () => cf.db };
});

vi.mock('@/lib/jobs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/jobs')>();
  return {
    ...actual,
    dispatchJob: async (kind: never, payload: never, opts: { idempotencyKey: string }) =>
      actual.insertJob(cf.db as never, kind, payload, opts.idempotencyKey),
  };
});

let db: ReturnType<typeof sqliteD1>;

beforeAll(() => {
  db = sqliteD1();
  cf.db = db;
});

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
  cf.hosted = true;
  try {
    db.raw.prepare('DELETE FROM "Job"').run();
  } catch {
    // First test: the queue's tables are created on first use.
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ----------------------------------------------------------------- helpers
/** A real PCM WAV of `seconds` of quiet tone (16 kHz mono). */
function wav(seconds: number): Buffer {
  const rate = 16_000;
  const samples = Math.round(seconds * rate);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * 220 * i) / rate)), 44 + i * 2);
  return buf;
}

function form(bytes: Buffer, name = 'take.wav', type = 'audio/wav'): FormData {
  const f = new FormData();
  f.append('file', new Blob([new Uint8Array(bytes)], { type }), name);
  return f;
}

async function voiceWithConsent(email: string): Promise<string> {
  await registerUser({ email });
  const create = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name: 'Hosted Voice', speakerName: 'Jane Doe', language: 'en-US' },
    headers: csrfHeader(),
  });
  const voiceId = ((await readJson(create)).profile as { id: string }).id;
  const consent = await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
    method: 'POST',
    body: { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker and I authorize this voice.', agreed: true },
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(consent.status).toBe(201);
  return voiceId;
}

async function upload(voiceId: string, bytes: Buffer, name?: string) {
  return callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, { method: 'POST', form: form(bytes, name), headers: csrfHeader() }, { id: voiceId });
}

function generate(voiceId: string) {
  return callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
    method: 'POST',
    body: { voiceProfileId: voiceId, text: 'A hosted generation from a checked sample.', language: 'en-US', speed: 1, stability: 0.5, outputFormat: 'wav' },
    headers: csrfHeader(),
  }, { id: voiceId });
}

function asNode(handler: (req: Request) => Promise<Response>, body: unknown) {
  return handler(
    new Request('http://localhost/api/internal/jobs', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
}

interface Claimed {
  id: string;
  kind: string;
  attempt: number;
  payload: SampleValidationPayload;
}

async function claim(): Promise<Claimed> {
  const res = await asNode(claimRoute, { nodeId: 'node-1', engines: ['mock'], version: '1.2.0' });
  const job = ((await readJson(res)) as { job: Claimed | null }).job;
  if (!job) throw new Error('no job to claim');
  return job;
}

/** Run the node's real check and report it, as node-worker does. */
async function validateAndReport(job: Claimed, override?: (outcome: Record<string, unknown>) => Record<string, unknown>) {
  const { ok: _ok, ...outcome } = await validateSampleForJob(job.payload);
  return asNode(completeRoute, {
    nodeId: 'node-1',
    jobId: job.id,
    attempt: job.attempt,
    outcome: override ? override(outcome) : outcome,
  });
}

// ------------------------------------------------------------------- tests
describe('hosted sample upload', () => {
  it('stores the raw file as pending and queues a validation job', async () => {
    const voiceId = await voiceWithConsent('pending@test.dev');
    const res = await upload(voiceId, wav(3));
    expect(res.status).toBe(201);
    const { sample, quality } = (await readJson(res)) as { sample: { id: string; status: string; storageKey: string }; quality: unknown };
    expect(sample.status).toBe('pending');
    expect(quality).toBeNull();
    expect(sample.storageKey).toMatch(new RegExp(`^users/[^/]+/voices/${voiceId}/samples/pending/[0-9a-f-]+\\.wav$`));
    expect(await getStorage().exists(sample.storageKey)).toBe(true);

    const job = await claim();
    expect(job.kind).toBe('sample_validation');
    expect(job.payload).toMatchObject({ sampleId: sample.id, voiceProfileId: voiceId, pendingKey: sample.storageKey, minSeconds: 2, maxSeconds: 600 });
    expect((await prisma.voiceProfile.findUniqueOrThrow({ where: { id: voiceId } })).status).toBe('processing');
  });

  it('refuses generation while no sample has passed the check', async () => {
    const voiceId = await voiceWithConsent('waiting@test.dev');
    await upload(voiceId, wav(3));
    const res = await generate(voiceId);
    expect(res.status).toBe(409);
    expect((await readJson(res)).error.code).toBe('NO_READY_SAMPLE');
  });

  it('a passing verdict makes the sample ready and the voice usable', async () => {
    const voiceId = await voiceWithConsent('ready@test.dev');
    const { sample } = (await readJson(await upload(voiceId, wav(3)))) as { sample: { id: string; storageKey: string } };
    const job = await claim();
    const res = await validateAndReport(job);
    expect(await readJson(res)).toEqual({ ok: true, status: 'succeeded' });

    const row = await prisma.voiceSample.findUniqueOrThrow({ where: { id: sample.id } });
    expect(row.status).toBe('ready');
    expect(row.durationSeconds).toBeCloseTo(3, 1);
    if (row.normalizedStorageKey) {
      // FFmpeg available: the normalized WAV replaced the raw upload.
      expect(row.storageKey).toBe(row.normalizedStorageKey);
      expect(row.storageKey).not.toContain('/pending/');
      expect(await getStorage().exists(sample.storageKey)).toBe(false);
    } else {
      expect(row.storageKey).toBe(sample.storageKey);
    }
    expect(await getStorage().exists(row.storageKey)).toBe(true);
    expect((await prisma.voiceProfile.findUniqueOrThrow({ where: { id: voiceId } })).status).toBe('ready');

    const gen = await generate(voiceId);
    expect(gen.status).toBe(202);
    const queued = db.raw.prepare(`SELECT "kind", "payload" FROM "Job" WHERE "kind" = 'generation'`).get() as { payload: string };
    expect(JSON.parse(queued.payload).requireDisclosure).toBe(true);
  });

  it('a failing verdict rejects the sample, deletes the file and records why', async () => {
    const voiceId = await voiceWithConsent('short@test.dev');
    const { sample } = (await readJson(await upload(voiceId, wav(1)))) as { sample: { id: string; storageKey: string } };
    await validateAndReport(await claim());

    const row = await prisma.voiceSample.findUniqueOrThrow({ where: { id: sample.id } });
    expect(row).toMatchObject({ status: 'rejected', sizeBytes: 0 });
    expect(JSON.parse(row.qualityWarnings ?? '[]')).toEqual(['Each sample must be at least 2 seconds long.']);
    expect(await getStorage().exists(sample.storageKey)).toBe(false);
    expect((await prisma.voiceProfile.findUniqueOrThrow({ where: { id: voiceId } })).status).toBe('pending');
    expect((await readJson(await generate(voiceId))).error.code).toBe('NO_READY_SAMPLE');
  });

  it('a job that cannot run rejects the sample with the reason', async () => {
    const voiceId = await voiceWithConsent('nodefail@test.dev');
    const { sample } = (await readJson(await upload(voiceId, wav(3)))) as { sample: { id: string } };
    const job = await claim();
    const res = await asNode(failRoute, {
      nodeId: 'node-1',
      jobId: job.id,
      attempt: job.attempt,
      failure: { code: 'SYNTHESIS_FAILED', message: 'FFprobe crashed while reading the file.', registration: null },
    });
    expect(await readJson(res)).toEqual({ ok: true, status: 'failed' });
    const row = await prisma.voiceSample.findUniqueOrThrow({ where: { id: sample.id } });
    expect(row.status).toBe('rejected');
    expect(JSON.parse(row.qualityWarnings ?? '[]')).toEqual(['FFprobe crashed while reading the file.']);
  });

  it('rejects a non-audio file at upload without queuing anything', async () => {
    const voiceId = await voiceWithConsent('notaudio@test.dev');
    const res = await upload(voiceId, Buffer.from('this is plainly not a wave file at all'), 'fake.wav');
    expect(res.status).toBe(400);
    expect((await readJson(res)).error.code).toBe('INVALID_AUDIO');
    expect(await prisma.voiceSample.count({ where: { voiceProfileId: voiceId } })).toBe(0);
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM "Job"').get() as { n: number }).n).toBe(0);
  });

  it('refuses a verdict that points outside the voice’s sample folder', async () => {
    const voiceId = await voiceWithConsent('foreignkey@test.dev');
    const { sample } = (await readJson(await upload(voiceId, wav(3)))) as { sample: { id: string } };
    const job = await claim();
    for (const key of ['users/someone-else/voices/v/samples/a1b2.wav', `${job.payload.pendingKey}`]) {
      const res = await validateAndReport(job, (o) => ({ ...o, verdict: 'ready', normalizedStorageKey: key }));
      expect(res.status).toBe(400);
      expect((await readJson(res)).error.code).toBe('INVALID_RESULT');
    }
    expect((await prisma.voiceSample.findUniqueOrThrow({ where: { id: sample.id } })).status).toBe('pending');
  });
});

describe('local upload is unchanged', () => {
  it('validates inline and stores a ready sample (no job)', async () => {
    cf.hosted = false;
    const voiceId = await voiceWithConsent('local@test.dev');
    const res = await upload(voiceId, wav(3));
    expect(res.status).toBe(201);
    const { sample } = (await readJson(res)) as { sample: { status: string; storageKey: string } };
    expect(sample.status).toBe('ready');
    expect(sample.storageKey).not.toContain('/pending/');
    let jobs = 0;
    try {
      jobs = (db.raw.prepare('SELECT COUNT(*) AS n FROM "Job"').get() as { n: number }).n;
    } catch {
      // The queue was never touched.
    }
    expect(jobs).toBe(0);
  });
});
