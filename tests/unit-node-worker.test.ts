import { describe, it, expect, vi } from 'vitest';
import { startNodeWorker, type ClaimedJob, type JobHandler, type NodeWorkerOptions } from '@/lib/node-worker';

// M19b Task 9 — the generation node's loop, against a fake hosted site:
// claim → heartbeat → complete | fail, idle backoff, and what happens to a
// result whose lease was lost.

interface Call {
  path: string;
  body: Record<string, unknown>;
}

type Responder = (path: string, body: Record<string, unknown>) => { status: number; body?: unknown };

/** A fake hosted site: records calls, answers via `respond`. */
function fakeSite(respond: Responder) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: { body: string }) => {
    const path = url.split('/api/internal/jobs/')[1];
    const body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ path, body });
    const r = respond(path, body);
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl, paths: () => calls.map((c) => c.path) };
}

const JOB: ClaimedJob = { id: 'job-1', kind: 'generation', attempt: 1, payload: { generationId: 'g-1' } };

/** Hands out `jobs` once each, then nothing. */
function claimsOnce(jobs: ClaimedJob[], other: Responder = () => ({ status: 200, body: { ok: true } })): Responder {
  const queue = [...jobs];
  return (path, body) => (path === 'claim' ? { status: 200, body: { job: queue.shift() ?? null } } : other(path, body));
}

function options(fetchImpl: typeof fetch, handlers: Record<string, JobHandler>, over: Partial<NodeWorkerOptions> = {}) {
  return {
    hostedUrl: 'https://hosted.example/',
    token: 'node-token-0123456789abcdefghijklmnopq',
    nodeId: 'node-1',
    engines: ['pocket'],
    version: '1.2.0',
    handlers,
    fetchImpl,
    idleMinMs: 1,
    idleMaxMs: 4,
    ...over,
  };
}

async function until(check: () => boolean, ms = 2_000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 2));
  }
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('node worker', () => {
  it('claims, heartbeats while working, then completes with the bearer token', async () => {
    const site = fakeSite(claimsOnce([JOB]));
    const run = vi.fn(async () => {
      await delay(60);
      return { ok: true as const, outcome: { storageKey: 'users/u/generations/a.wav' } };
    });
    const worker = startNodeWorker(options(site.fetchImpl, { generation: { run } }, { heartbeatMs: 10 }));
    await until(() => site.paths().includes('complete'));
    await worker.stop();

    expect(run.mock.calls[0]?.[0 as never]).toEqual({ generationId: 'g-1' });
    expect(site.calls[0]).toEqual({ path: 'claim', body: { nodeId: 'node-1', engines: ['pocket'], version: '1.2.0' } });
    expect(site.paths().filter((p) => p === 'heartbeat').length).toBeGreaterThan(0);
    expect(site.calls.find((c) => c.path === 'heartbeat')?.body).toEqual({ nodeId: 'node-1', jobId: 'job-1', attempt: 1 });
    expect(site.calls.find((c) => c.path === 'complete')?.body).toEqual({
      nodeId: 'node-1',
      jobId: 'job-1',
      attempt: 1,
      outcome: { storageKey: 'users/u/generations/a.wav' },
    });
    // No heartbeat after the job finished.
    const done = site.paths().lastIndexOf('complete');
    expect(site.paths().slice(done).includes('heartbeat')).toBe(false);
  });

  it('sends the token and posts to the hosted site', async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, auth: init.headers.authorization });
      return new Response(JSON.stringify({ job: null }), { status: 200 });
    }) as unknown as typeof fetch;
    const worker = startNodeWorker(options(fetchImpl, {}));
    await until(() => seen.length > 0);
    await worker.stop();
    expect(seen[0]).toEqual({
      url: 'https://hosted.example/api/internal/jobs/claim',
      auth: 'Bearer node-token-0123456789abcdefghijklmnopq',
    });
  });

  it('reports a failed result through fail (not retryable)', async () => {
    const site = fakeSite(claimsOnce([JOB]));
    const failure = { code: 'SYNTHESIS_FAILED' as const, message: 'engine crashed', registration: null };
    const worker = startNodeWorker(options(site.fetchImpl, { generation: { run: async () => ({ ok: false, failure }) } }));
    await until(() => site.paths().includes('fail'));
    await worker.stop();
    expect(site.calls.find((c) => c.path === 'fail')?.body).toEqual({ nodeId: 'node-1', jobId: 'job-1', attempt: 1, failure });
    expect(site.paths()).not.toContain('complete');
  });

  it('marks a crash in the handler retryable', async () => {
    const site = fakeSite(claimsOnce([JOB]));
    const run = async (): Promise<never> => {
      throw new Error('out of memory');
    };
    const worker = startNodeWorker(options(site.fetchImpl, { generation: { run } }));
    await until(() => site.paths().includes('fail'));
    await worker.stop();
    expect(site.calls.find((c) => c.path === 'fail')?.body).toMatchObject({
      retryable: true,
      failure: { code: 'SYNTHESIS_FAILED', message: 'out of memory' },
    });
  });

  it('fails a job of a kind it has no handler for', async () => {
    const site = fakeSite(claimsOnce([{ ...JOB, kind: 'sample_validation' }]));
    const worker = startNodeWorker(options(site.fetchImpl, {}));
    await until(() => site.paths().includes('fail'));
    await worker.stop();
    expect(site.calls.find((c) => c.path === 'fail')?.body).toMatchObject({
      failure: { message: 'This node cannot run sample_validation jobs.' },
    });
  });

  it('discards the audio when the site answers 409 (another attempt owns the job)', async () => {
    const site = fakeSite(claimsOnce([JOB], (path) => (path === 'complete' ? { status: 409 } : { status: 200 })));
    const discard = vi.fn(async () => undefined);
    const outcome = { storageKey: 'users/u/generations/late.wav' };
    const worker = startNodeWorker(options(site.fetchImpl, { generation: { run: async () => ({ ok: true, outcome }), discard } }));
    await until(() => discard.mock.calls.length > 0);
    await worker.stop();
    expect((discard.mock.calls[0] as unknown[])[0]).toEqual(outcome);
  });

  it('does not report at all once a heartbeat says the lease is lost', async () => {
    const site = fakeSite(claimsOnce([JOB], (path) => (path === 'heartbeat' ? { status: 409 } : { status: 200 })));
    const discard = vi.fn(async () => undefined);
    const run = async () => {
      await delay(60);
      return { ok: true as const, outcome: { storageKey: 'k' } };
    };
    const worker = startNodeWorker(options(site.fetchImpl, { generation: { run, discard } }, { heartbeatMs: 10 }));
    await until(() => discard.mock.calls.length > 0);
    await worker.stop();
    expect(site.paths()).not.toContain('complete');
  });

  it('backs off from the minimum to the maximum while idle, and resets after a job', async () => {
    const waits: number[] = [];
    let claims = 0;
    const site = fakeSite((path) => {
      if (path !== 'claim') return { status: 200 };
      claims++;
      return { status: 200, body: { job: claims === 5 ? JOB : null } };
    });
    const sleep = async (ms: number) => {
      waits.push(ms);
      await new Promise((r) => setTimeout(r, 0));
    };
    const handlers = { generation: { run: async () => ({ ok: true as const, outcome: {} }) } };
    const worker = startNodeWorker(options(site.fetchImpl, handlers, { sleep, idleMinMs: 2_000, idleMaxMs: 30_000 }));
    await until(() => waits.length >= 7);
    await worker.stop();
    // Claims 1–4 empty (2 s → 16 s), claim 5 runs the job, then empty again from 2 s.
    expect(waits.slice(0, 6)).toEqual([2_000, 4_000, 8_000, 16_000, 2_000, 4_000]);
  });

  it('keeps polling through hosted-site errors', async () => {
    let claims = 0;
    const site = fakeSite((path) => {
      if (path === 'claim') claims++;
      return claims < 3 ? { status: 502 } : { status: 200, body: { job: null } };
    });
    const worker = startNodeWorker(options(site.fetchImpl, {}));
    await until(() => claims >= 4);
    await worker.stop();
  });

  it('does not claim while the engine is not ready, then resumes', async () => {
    const site = fakeSite(claimsOnce([JOB]));
    let engineUp = false;
    let checks = 0;
    const ready = async () => {
      checks++;
      return engineUp;
    };
    const run = async () => ({ ok: true as const, outcome: { storageKey: 'k' } });
    const worker = startNodeWorker(options(site.fetchImpl, { generation: { run } }, { ready }));
    await until(() => checks >= 3);
    expect(site.calls).toEqual([]);

    engineUp = true;
    await until(() => site.paths().includes('complete'));
    await worker.stop();
  });

  it('treats a failing readiness check as not ready', async () => {
    const site = fakeSite(claimsOnce([JOB]));
    let checks = 0;
    const ready = async (): Promise<boolean> => {
      checks++;
      throw new Error('health probe blew up');
    };
    const worker = startNodeWorker(options(site.fetchImpl, {}, { ready }));
    await until(() => checks >= 2);
    await worker.stop();
    expect(site.calls).toEqual([]);
  });

  it('gives handlers storage that goes through the site under the lease', async () => {
    const requests: Array<{ method: string; url: URL; auth: string | null; body?: string }> = [];
    const fetchImpl = (async (url: string, init: RequestInit & { headers: Record<string, string> }) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/file')) {
        requests.push({
          method: init.method ?? 'GET',
          url: u,
          auth: init.headers.authorization,
          body: init.body ? Buffer.from(init.body as Uint8Array).toString() : undefined,
        });
        if (u.searchParams.get('key') === 'missing') return new Response('{}', { status: 404 });
        return new Response('sample-bytes', { status: 200, headers: { 'content-type': 'audio/wav' } });
      }
      if (u.pathname.endsWith('/claim')) {
        const job = requests.length === 0 && !claimed ? JOB : null;
        claimed = true;
        return new Response(JSON.stringify({ job }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    let claimed = false;
    let seen: { read?: string; missing?: unknown; done?: boolean } = {};
    const run: JobHandler['run'] = async (_payload, storage) => {
      const read = (await storage.get('in.wav'))?.body.toString();
      const missing = await storage.get('missing');
      await storage.put('out.wav', Buffer.from('audio-out'), 'audio/wav');
      await storage.delete('out.wav');
      seen = { read, missing, done: true };
      return { ok: true, outcome: {} };
    };
    const worker = startNodeWorker(options(fetchImpl, { generation: { run } }));
    await until(() => seen.done === true);
    await worker.stop();

    expect(seen).toMatchObject({ read: 'sample-bytes', missing: null });
    expect(requests.map((r) => r.method)).toEqual(['GET', 'GET', 'PUT', 'DELETE']);
    expect(requests[2]?.body).toBe('audio-out');
    expect(requests[0]?.auth).toBe('Bearer node-token-0123456789abcdefghijklmnopq');
    expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({ nodeId: 'node-1', jobId: 'job-1', attempt: '1', key: 'in.wav' });
  });

  it('stop() lets the running job finish and report', async () => {
    const site = fakeSite(claimsOnce([JOB]));
    let started = false;
    const run = async () => {
      started = true;
      await delay(40);
      return { ok: true as const, outcome: { storageKey: 'k' } };
    };
    const worker = startNodeWorker(options(site.fetchImpl, { generation: { run } }));
    await until(() => started);
    await worker.stop();
    expect(site.paths()).toContain('complete');
  });
});
