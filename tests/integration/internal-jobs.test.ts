import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { sqliteD1 } from '../d1-sqlite';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';
import { POST as consentRoute } from '@/app/api/voices/[id]/consent/route';
import { POST as generateRoute } from '@/app/api/voices/[id]/generate/route';
import { POST as claimRoute } from '@/app/api/internal/jobs/claim/route';
import { POST as heartbeatRoute } from '@/app/api/internal/jobs/heartbeat/route';
import { POST as completeRoute } from '@/app/api/internal/jobs/complete/route';
import { POST as failRoute } from '@/app/api/internal/jobs/fail/route';
import { GET as fileGet, PUT as filePut, DELETE as fileDelete } from '@/app/api/internal/jobs/file/route';
import { getStorage } from '@/lib/storage';
import { synthesizeSpeech } from '@/lib/audio';
import { prisma } from '@/lib/db';
import { ABANDON_MS, LEASE_MS } from '@/lib/job-queue';
import { reapAbandonedJobs } from '@/lib/job-settle';
import { synthesizeForJob, type GenerationJobPayload } from '@/lib/services/generation-job';

// M19b Task 8 — the internal jobs API a generation node uses: claim →
// heartbeat → complete | fail. Generations are submitted through the real
// route and settled into the real test database; only the queue lives in a
// SQLite-backed D1 fake, as it would in D1 on the hosted site.

const TOKEN = vi.hoisted(() => {
  const token = 'test-node-token-0123456789abcdefghijklmnop';
  process.env.GENERATION_NODE_TOKEN = token;
  return token;
});

const cf = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock('@/lib/job-queue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/job-queue')>();
  return { ...actual, jobQueueDb: () => cf.db };
});

// Submissions take the hosted path: a Job row, not the in-process queue.
vi.mock('@/lib/jobs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/jobs')>();
  return {
    ...actual,
    dispatchJob: async (kind: never, payload: never, opts: { idempotencyKey: string }) =>
      actual.insertJob(cf.db as never, kind, payload, opts.idempotencyKey),
  };
});

let db: ReturnType<typeof sqliteD1>;
let skew = 0;
const realNow = Date.now;

beforeAll(() => {
  db = sqliteD1();
  cf.db = db;
});

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
  skew = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow.call(Date) + skew);
  // The schema exists after the first queue call; clear rows between tests.
  try {
    db.raw.prepare('DELETE FROM "Job"').run();
    db.raw.prepare('DELETE FROM "NodeHeartbeat"').run();
  } catch {
    // First test: tables not created yet.
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ----------------------------------------------------------------- helpers
function wavForm(text: string): FormData {
  const form = new FormData();
  form.append('file', new Blob([synthesizeSpeech({ text, includeDisclosure: false }).buffer], { type: 'audio/wav' }), 'sample.wav');
  return form;
}

async function readyVoice(email: string): Promise<string> {
  await registerUser({ email });
  const create = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name: 'Node Voice', speakerName: 'Jane Doe', language: 'en-US' },
    headers: csrfHeader(),
  });
  const voiceId = ((await readJson(create)).profile as { id: string }).id;
  const up = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, {
    method: 'POST',
    form: wavForm('A sufficiently long sample sentence for the internal jobs tests.'),
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(up.status).toBe(201);
  const consent = await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
    method: 'POST',
    body: { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker and I authorize this voice.', agreed: true },
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(consent.status).toBe(201);
  return voiceId;
}

async function submit(voiceId: string): Promise<string> {
  const res = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
    method: 'POST',
    body: {
      voiceProfileId: voiceId,
      text: 'A hosted generation that a generation node will synthesize.',
      language: 'en-US',
      speed: 1,
      stability: 0.5,
      outputFormat: 'wav',
    },
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(res.status).toBe(202);
  return ((await readJson(res)).generation as { id: string }).id;
}

type Handler = (req: Request) => Promise<Response>;

function asNode(handler: Handler, body: unknown, token: string = TOKEN): Promise<Response> {
  return handler(
    new Request('http://localhost/api/internal/jobs', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
}

interface Claimed {
  id: string;
  kind: string;
  attempt: number;
  payload: GenerationJobPayload;
}

async function claim(nodeId = 'node-1'): Promise<Claimed | null> {
  const res = await asNode(claimRoute, { nodeId, engines: ['mock'], version: '1.2.0' });
  expect(res.status).toBe(200);
  return ((await readJson(res)) as { job: Claimed | null }).job;
}

async function outcomeFor(job: Claimed) {
  const out = await synthesizeForJob(job.payload);
  if (!out.ok) throw new Error(`synthesis failed: ${out.message}`);
  return out;
}

function complete(job: Claimed, outcome: unknown, nodeId = 'node-1') {
  return asNode(completeRoute, { nodeId, jobId: job.id, attempt: job.attempt, outcome });
}

function jobRow(id: string) {
  return db.raw.prepare('SELECT * FROM "Job" WHERE "id" = ?').get(id) as { status: string; attempts: number; error: string | null };
}

async function ledger(generationId: string) {
  return prisma.usageLedger.findMany({ where: { generationId } });
}

// ------------------------------------------------------------------- tests
describe('node authentication', () => {
  it('rejects a missing or wrong token with a bare 401', async () => {
    for (const res of [
      await claimRoute(new Request('http://localhost/api/internal/jobs/claim', { method: 'POST', body: '{}' })),
      await asNode(claimRoute, { nodeId: 'n', engines: [], version: '' }, 'wrong-token-wrong-token-wrong-token-xx'),
    ]) {
      expect(res.status).toBe(401);
      expect((await readJson(res)).error).toEqual({ code: 'UNAUTHORIZED', message: 'Unauthorized.' });
    }
  });

  it('does not accept a user session in place of the token', async () => {
    await registerUser({ email: 'session@test.dev' });
    const res = await callRoute(claimRoute, '/api/internal/jobs/claim', {
      method: 'POST',
      body: { nodeId: 'n', engines: [], version: '' },
      headers: csrfHeader(),
    });
    expect(res.status).toBe(401);
  });
});

describe('file transfer through the site', () => {
  function fileCall(
    handler: (req: Request) => Promise<Response>,
    job: Claimed,
    key: string,
    init: { method?: string; body?: Buffer; token?: string; attempt?: number } = {}
  ) {
    const q = new URLSearchParams({ nodeId: 'node-1', jobId: job.id, attempt: String(init.attempt ?? job.attempt), key });
    return handler(
      new Request(`http://localhost/api/internal/jobs/file?${q}`, {
        method: init.method ?? 'GET',
        headers: init.token === '' ? {} : { authorization: `Bearer ${init.token ?? TOKEN}` },
        body: init.body ? new Uint8Array(init.body) : undefined,
      })
    );
  }

  /** A claimed job whose payload names a reference sample to read. */
  async function claimedWithInput(email: string) {
    await submit(await readyVoice(email));
    const job = (await claim())!;
    const input = `users/${job.payload.userId}/voices/${job.payload.input.voiceProfileId}/samples/${job.id}.wav`;
    await getStorage().put(input, Buffer.from('reference-bytes'), 'audio/wav');
    job.payload.registration = { voiceProfileId: 'v', name: 'n', speakerName: 's', sample: { id: 's', storageKey: input, durationSeconds: 5, format: 'wav' } };
    db.raw.prepare('UPDATE "Job" SET "payload" = ? WHERE "id" = ?').run(JSON.stringify(job.payload), job.id);
    return { job, input, output: `users/${job.payload.userId}/generations/${job.id}.wav` };
  }

  it('reads the input and writes the output under a held lease', async () => {
    const { job, input, output } = await claimedWithInput('files@test.dev');

    const read = await fileCall(fileGet, job, input);
    expect(read.status).toBe(200);
    expect(Buffer.from(await read.arrayBuffer()).toString()).toBe('reference-bytes');

    const write = await fileCall(filePut, job, output, { method: 'PUT', body: Buffer.from('generated-audio') });
    expect(write.status).toBe(200);
    expect((await getStorage().get(output))?.body.toString()).toBe('generated-audio');

    expect((await fileCall(fileDelete, job, output, { method: 'DELETE' })).status).toBe(204);
    expect(await getStorage().exists(output)).toBe(false);
  });

  it('needs the token', async () => {
    const { job, input } = await claimedWithInput('filetoken@test.dev');
    expect((await fileCall(fileGet, job, input, { token: '' })).status).toBe(401);
    expect((await fileCall(fileGet, job, input, { token: 'wrong-token-wrong-token-wrong-token-xx' })).status).toBe(401);
  });

  it('refuses files outside the job, even with a valid lease', async () => {
    const { job, output } = await claimedWithInput('filescope@test.dev');
    const other = 'users/someone-else/generations/a1b2.wav';
    await getStorage().put(other, Buffer.from('private'), 'audio/wav');

    expect((await fileCall(fileGet, job, other)).status).toBe(403);
    expect((await fileCall(fileGet, job, output)).status).toBe(403); // output is not an input
    expect((await fileCall(filePut, job, other, { method: 'PUT', body: Buffer.from('x') })).status).toBe(403);
    expect((await fileCall(fileDelete, job, other, { method: 'DELETE' })).status).toBe(403);
    expect((await getStorage().get(other))?.body.toString()).toBe('private');
  });

  it('refuses reads and writes from an attempt that lost the lease, but lets it clean up', async () => {
    const { job, input, output } = await claimedWithInput('filestale@test.dev');
    await fileCall(filePut, job, output, { method: 'PUT', body: Buffer.from('late-audio') });
    skew += LEASE_MS + 1_000;
    expect((await claim())!.attempt).toBe(2);

    expect((await fileCall(fileGet, job, input)).status).toBe(409);
    expect((await fileCall(filePut, job, output, { method: 'PUT', body: Buffer.from('y') })).status).toBe(409);
    expect((await fileCall(fileDelete, job, output, { method: 'DELETE' })).status).toBe(204);
  });

  it('will not delete the audio a finished job points at', async () => {
    const { job } = await claimedWithInput('filekeep@test.dev');
    const outcome = await outcomeFor(job);
    expect((await complete(job, outcome)).status).toBe(200);
    const res = await fileCall(fileDelete, job, outcome.storageKey, { method: 'DELETE' });
    expect(res.status).toBe(409);
    expect(await getStorage().exists(outcome.storageKey)).toBe(true);
  });
});

describe('job lifecycle', () => {
  it('claim → heartbeat → complete settles the generation once', async () => {
    const generationId = await submit(await readyVoice('happy@test.dev'));
    const job = await claim();
    expect(job).toMatchObject({ kind: 'generation', attempt: 1 });
    expect(job!.payload.generationId).toBe(generationId);

    const node = db.raw.prepare('SELECT * FROM "NodeHeartbeat"').get() as { nodeId: string; engines: string; version: string };
    expect(node).toMatchObject({ nodeId: 'node-1', engines: '["mock"]', version: '1.2.0' });

    const beat = await asNode(heartbeatRoute, { nodeId: 'node-1', jobId: job!.id, attempt: 1 });
    expect(beat.status).toBe(200);

    const outcome = await outcomeFor(job!);
    const res = await complete(job!, outcome);
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ ok: true, status: 'succeeded' });

    const row = await prisma.speechGeneration.findUniqueOrThrow({ where: { id: generationId } });
    expect(row).toMatchObject({ status: 'complete', storageKey: outcome.storageKey });
    expect(jobRow(job!.id).status).toBe('succeeded');
    const entries = await ledger(generationId);
    expect(entries).toHaveLength(1);
    expect(entries[0].status).toBe('settled');

    // A repeated complete for the same lease is a no-op.
    const again = await complete(job!, outcome);
    expect(await readJson(again)).toEqual({ ok: true, duplicate: true });
    const after = await ledger(generationId);
    expect(after).toHaveLength(1);
    expect(after[0].settledCredits).toBe(entries[0].settledCredits);

    expect(await claim()).toBeNull();
  });

  it('ignores a late result from an expired attempt (no double settle, its audio unused)', async () => {
    const generationId = await submit(await readyVoice('stale@test.dev'));
    const first = (await claim())!;
    skew += LEASE_MS + 1_000; // first lease expires while the node is still working
    const second = (await claim())!;
    expect(second).toMatchObject({ id: first.id, attempt: 2 });

    const lateOutcome = await outcomeFor(first);
    const late = await complete(first, lateOutcome);
    expect(late.status).toBe(409);
    expect((await readJson(late)).error.code).toBe('STALE_LEASE');
    expect((await prisma.speechGeneration.findUniqueOrThrow({ where: { id: generationId } })).status).toBe('processing');

    const outcome = await outcomeFor(second);
    expect((await complete(second, outcome)).status).toBe(200);
    const row = await prisma.speechGeneration.findUniqueOrThrow({ where: { id: generationId } });
    expect(row.storageKey).toBe(outcome.storageKey);
    expect(row.storageKey).not.toBe(lateOutcome.storageKey);
    expect((await ledger(generationId)).map((e) => e.status)).toEqual(['settled']);

    // The lost lease cannot be renewed either.
    const beat = await asNode(heartbeatRoute, { nodeId: 'node-1', jobId: first.id, attempt: 1 });
    expect(beat.status).toBe(409);
  });

  it('fails the job and releases credits after the third expired attempt', async () => {
    const generationId = await submit(await readyVoice('expiry@test.dev'));
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect((await claim())!.attempt).toBe(attempt);
      skew += LEASE_MS + 1_000;
    }
    expect(await claim()).toBeNull(); // the claim's reap fails it instead

    const row = await prisma.speechGeneration.findUniqueOrThrow({ where: { id: generationId } });
    expect(row.status).toBe('failed');
    expect(row.error).toMatch(/stopped responding/);
    expect((await ledger(generationId)).map((e) => e.status)).toEqual(['released']);
  });

  it('releases credits when no node picks the job up within 15 minutes', async () => {
    const generationId = await submit(await readyVoice('outage@test.dev'));
    skew += ABANDON_MS - 1_000;
    expect(await reapAbandonedJobs()).toBe(0);
    skew += 2_000;
    expect(await reapAbandonedJobs()).toBe(1);

    const row = await prisma.speechGeneration.findUniqueOrThrow({ where: { id: generationId } });
    expect(row.status).toBe('failed');
    expect(row.error).toMatch(/No generation node/);
    const entries = await ledger(generationId);
    expect(entries.map((e) => e.status)).toEqual(['released']);
    expect(entries[0].settledCredits).toBe(0);
  });

  it('requeues a retryable failure, then settles a terminal one as failed', async () => {
    const generationId = await submit(await readyVoice('fail@test.dev'));
    const first = (await claim())!;
    const failure = { code: 'SYNTHESIS_FAILED', message: 'engine restarting', registration: null };

    const retry = await asNode(failRoute, { nodeId: 'node-1', jobId: first.id, attempt: 1, failure, retryable: true });
    expect(await readJson(retry)).toEqual({ ok: true, status: 'queued' });
    expect(jobRow(first.id)).toMatchObject({ status: 'queued', attempts: 1 });

    const second = (await claim())!;
    const terminal = await asNode(failRoute, {
      nodeId: 'node-1',
      jobId: second.id,
      attempt: 2,
      failure: { ...failure, message: 'engine crashed' },
    });
    expect(await readJson(terminal)).toEqual({ ok: true, status: 'failed' });

    const row = await prisma.speechGeneration.findUniqueOrThrow({ where: { id: generationId } });
    expect(row).toMatchObject({ status: 'failed', error: 'engine crashed' });
    expect((await ledger(generationId)).map((e) => e.status)).toEqual(['released']);
  });

  it('rejects audio stored outside the generation owner’s namespace, changing nothing', async () => {
    const generationId = await submit(await readyVoice('foreign@test.dev'));
    const job = (await claim())!;
    const outcome = await outcomeFor(job);
    const res = await complete(job, { ...outcome, storageKey: 'users/someone-else/generations/a1b2c3.wav' });
    expect(res.status).toBe(400);
    expect((await readJson(res)).error.code).toBe('INVALID_RESULT');
    expect(jobRow(job.id).status).toBe('leased');
    expect((await prisma.speechGeneration.findUniqueOrThrow({ where: { id: generationId } })).status).toBe('processing');
  });

  it('drops a generation deleted while queued and releases its reservation', async () => {
    const generationId = await submit(await readyVoice('deleted@test.dev'));
    await prisma.speechGeneration.update({ where: { id: generationId }, data: { deletedAt: new Date() } });
    expect(await claim()).toBeNull();
    expect((await ledger(generationId)).map((e) => e.status)).toEqual(['released']);
  });
});
