import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sqliteD1 } from './d1-sqlite';
import type { JobPayload } from '@/lib/jobs';

// M19b Task 6 — dispatchJob runs work in-process on Node and queues a Job row
// in D1 on the hosted runtime, at most once per idempotency key.

const cf = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    if (!cf.db) throw new Error('no OpenNext context');
    return { env: { DB: cf.db } };
  },
}));

// Fresh modules per test: ensureD1Schema memoizes per isolate.
async function load() {
  vi.resetModules();
  return import('@/lib/jobs');
}

const PAYLOAD: JobPayload['sample_validation'] = {
  sampleId: 's-1',
  userId: 'u-1',
  voiceProfileId: 'v-1',
  pendingKey: 'users/u-1/voices/v-1/samples/pending/s-1.wav',
  mimeType: 'audio/wav',
  filename: 'take-1.wav',
  minSeconds: 5,
  maxSeconds: 600,
};

interface JobRow {
  kind: string;
  payload: string;
  status: string;
  attempts: number;
  idempotencyKey: string;
  createdAt: number;
  updatedAt: number;
}

afterEach(() => {
  cf.db = undefined;
  vi.restoreAllMocks();
});

describe('dispatchJob on Node', () => {
  it('runs `local` exactly once through the in-process queue', async () => {
    const { dispatchJob, enqueueJob } = await load();
    const local = vi.fn(async () => 'done');

    await dispatchJob('sample_validation', PAYLOAD, { idempotencyKey: 'sample_validation:s-1', local });
    await enqueueJob(async () => undefined); // drain: the queue is serial

    expect(local).toHaveBeenCalledTimes(1);
  });

  it('keeps the queue alive when `local` fails', async () => {
    const { dispatchJob, enqueueJob } = await load();
    await dispatchJob('sample_validation', PAYLOAD, {
      idempotencyKey: 'k',
      local: async () => {
        throw new Error('boom');
      },
    });
    await expect(enqueueJob(async () => 'next')).resolves.toBe('next');
  });
});

describe('dispatchJob on the hosted runtime', () => {
  let db: ReturnType<typeof sqliteD1>;

  beforeEach(() => {
    db = sqliteD1();
    cf.db = db;
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  });

  const rows = () => db.raw.prepare('SELECT * FROM "Job"').all() as JobRow[];

  it('queues one Job row and never runs `local`', async () => {
    const { dispatchJob } = await load();
    const local = vi.fn(async () => undefined);

    await dispatchJob('sample_validation', PAYLOAD, { idempotencyKey: 'sample_validation:s-1', local });

    expect(local).not.toHaveBeenCalled();
    const all = rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      kind: 'sample_validation',
      status: 'queued',
      attempts: 0,
      idempotencyKey: 'sample_validation:s-1',
      createdAt: 1_800_000_000_000,
      updatedAt: 1_800_000_000_000,
    });
    expect(JSON.parse(all[0].payload)).toEqual(PAYLOAD);
  });

  it('inserts once when the same key is dispatched twice', async () => {
    const { dispatchJob } = await load();
    const local = vi.fn(async () => undefined);
    const opts = { idempotencyKey: 'sample_validation:s-1', local };

    await dispatchJob('sample_validation', PAYLOAD, opts);
    await dispatchJob('sample_validation', { ...PAYLOAD, mimeType: 'audio/mpeg' }, opts);

    const all = rows();
    expect(all).toHaveLength(1);
    // The first dispatch wins; the duplicate changes nothing.
    expect(JSON.parse(all[0].payload).mimeType).toBe('audio/wav');
    expect(local).not.toHaveBeenCalled();
  });

  it('queues separate rows for different keys', async () => {
    const { dispatchJob } = await load();
    const local = async () => undefined;
    await dispatchJob('sample_validation', PAYLOAD, { idempotencyKey: 'sample_validation:s-1', local });
    await dispatchJob('sample_validation', { ...PAYLOAD, sampleId: 's-2' }, { idempotencyKey: 'sample_validation:s-2', local });
    expect(rows().map((r) => r.idempotencyKey).sort()).toEqual(['sample_validation:s-1', 'sample_validation:s-2']);
  });
});
