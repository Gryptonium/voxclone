import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { sqliteD1 } from '../d1-sqlite';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';
import { POST as consentRoute } from '@/app/api/voices/[id]/consent/route';
import { POST as generateRoute } from '@/app/api/voices/[id]/generate/route';
import { GET as getGenerationRoute } from '@/app/api/generations/[id]/route';
import { GET as listGenerationsRoute } from '@/app/api/generations/route';
import { GET as serverStatusRoute } from '@/app/api/server/status/route';
import { POST as claimRoute } from '@/app/api/internal/jobs/claim/route';
import { synthesizeSpeech } from '@/lib/audio';
import { NODE_OFFLINE_MS, queueStatus, recordNode } from '@/lib/job-queue';

// M19b Task 11 — what the hosted site tells users about its generation node:
// node online/offline and queue depth on the server status page, and
// "waiting for the generation server" on queued generations.

const TOKEN = vi.hoisted(() => {
  const token = 'test-node-token-0123456789abcdefghijklmnop';
  process.env.GENERATION_NODE_TOKEN = token;
  return token;
});

const cf = vi.hoisted(() => ({ db: undefined as unknown, hosted: true }));

vi.mock('@/lib/runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/runtime')>();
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
  return { ...actual, jobQueueDb: () => (cf.hosted ? cf.db : undefined) };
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
    db.raw.prepare('DELETE FROM "NodeHeartbeat"').run();
  } catch {
    // First test: the queue's tables are created on first use.
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

function wavForm(text: string): FormData {
  const form = new FormData();
  form.append('file', new Blob([synthesizeSpeech({ text, includeDisclosure: false }).buffer], { type: 'audio/wav' }), 'sample.wav');
  return form;
}

/** A voice with a ready sample (uploaded on the local path, checked inline). */
async function readyVoice(email: string): Promise<string> {
  cf.hosted = false;
  await registerUser({ email });
  const create = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name: 'Status Voice', speakerName: 'Jane Doe', language: 'en-US' },
    headers: csrfHeader(),
  });
  const voiceId = ((await readJson(create)).profile as { id: string }).id;
  await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, {
    method: 'POST',
    form: wavForm('A sufficiently long sample sentence for the status tests.'),
    headers: csrfHeader(),
  }, { id: voiceId });
  await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
    method: 'POST',
    body: { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker and I authorize this voice.', agreed: true },
    headers: csrfHeader(),
  }, { id: voiceId });
  cf.hosted = true;
  return voiceId;
}

async function submit(voiceId: string): Promise<string> {
  const res = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
    method: 'POST',
    body: { voiceProfileId: voiceId, text: 'A hosted generation waiting in the queue.', language: 'en-US', speed: 1, stability: 0.5, outputFormat: 'wav' },
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(res.status).toBe(202);
  return ((await readJson(res)).generation as { id: string }).id;
}

function claimAsNode() {
  return claimRoute(
    new Request('http://localhost/api/internal/jobs/claim', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ nodeId: 'studio-pc', engines: ['mock', 'pocket'], version: '1.2.0' }),
    })
  );
}

describe('queueStatus', () => {
  it('reports nodes online until 90 s of silence, with their engines and the queue depth', async () => {
    const now = 1_800_000_000_000;
    await recordNode(db, { nodeId: 'fresh', engines: ['pocket'], version: '1.2.0' }, now - NODE_OFFLINE_MS);
    await recordNode(db, { nodeId: 'stale', engines: [], version: '1.1.0' }, now - NODE_OFFLINE_MS - 1);
    const status = await queueStatus(db, now);
    expect(status.online).toBe(true);
    expect(status.nodes).toEqual([
      { nodeId: 'fresh', lastSeenAt: now - NODE_OFFLINE_MS, online: true, engines: ['pocket'], version: '1.2.0' },
      { nodeId: 'stale', lastSeenAt: now - NODE_OFFLINE_MS - 1, online: false, engines: [], version: '1.1.0' },
    ]);
    expect(status).toMatchObject({ queued: 0, running: 0 });
  });

  it('is offline with no nodes at all', async () => {
    expect(await queueStatus(db, Date.now())).toEqual({ nodes: [], online: false, queued: 0, running: 0 });
  });
});

describe('hosted status surfaces', () => {
  it('a queued generation says it is waiting, and whether any node is online', async () => {
    const voiceId = await readyVoice('queued@test.dev');
    const id = await submit(voiceId);

    const waiting = await readJson(await callRoute(getGenerationRoute, `/api/generations/${id}`, {}, { id }));
    expect(waiting.generation.status).toBe('processing');
    expect(waiting.queue).toEqual({ state: 'queued', nodeOnline: false });

    const list = await readJson(await callRoute(listGenerationsRoute, '/api/generations'));
    expect(list.queue).toEqual({ [id]: { state: 'queued', nodeOnline: false } });

    // A node claims it: now running, and the node is online.
    expect((await claimAsNode()).status).toBe(200);
    const running = await readJson(await callRoute(getGenerationRoute, `/api/generations/${id}`, {}, { id }));
    expect(running.queue).toEqual({ state: 'running', nodeOnline: true });
  });

  it('server status reports the nodes and queue instead of probing the engine', async () => {
    const voiceId = await readyVoice('status@test.dev');
    await submit(voiceId);
    await submit(voiceId);

    const before = await readJson(await callRoute(serverStatusRoute, '/api/server/status'));
    expect(before.generationNodes).toEqual({ nodes: [], online: false, queued: 2, running: 0 });
    expect(before.provider.ok).toBe(false);
    expect(before.provider.detail).toMatch(/No generation node is online/);

    await claimAsNode();
    const after = await readJson(await callRoute(serverStatusRoute, '/api/server/status'));
    expect(after.generationNodes).toMatchObject({ online: true, queued: 1, running: 1 });
    expect(after.generationNodes.nodes[0]).toMatchObject({ nodeId: 'studio-pc', online: true, engines: ['mock', 'pocket'] });
    expect(after.provider).toMatchObject({ ok: true, detail: 'Generation node studio-pc online.' });
  });

  it('local: no queue fields, and the status page keeps its own probe', async () => {
    cf.hosted = false;
    await registerUser({ email: 'local-status@test.dev' });
    const status = await readJson(await callRoute(serverStatusRoute, '/api/server/status'));
    expect(status.generationNodes).toBeNull();
    const list = await readJson(await callRoute(listGenerationsRoute, '/api/generations'));
    expect(list.queue).toEqual({});
  });
});
