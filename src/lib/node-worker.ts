import 'server-only';
import { hostname } from 'node:os';
import { env } from './env';
import { log } from './errors';
import { RELEASE } from './release';
import { mimeForKey, type JobStorage, type StorageObject } from './storage';
import type { GenerationOutcome, GenerationFailure } from './services/generation-job';

// ===========================================================================
// M19b — GENERATION NODE
//
// A Node build started with VOCLONE_NODE_ROLE=worker does the hosted site's
// synthesis: it polls /api/internal/jobs/claim over outbound HTTPS (no open
// port, works behind a home router), runs one job at a time — the same
// serial behavior as the in-process queue — renews the lease every 30 s
// while it works, and reports complete or fail. Idle polling backs off from
// 2 s to 30 s. stop() lets the current job finish and report, then ends.
//
// The node never reads the hosted database: the job payload carries what it
// needs, and files go through the site (/api/internal/jobs/file) under the
// job's lease, so the node holds no storage credentials.
// ===========================================================================

export interface NodeFailure {
  code: GenerationFailure['code'];
  message: string;
  registration: GenerationFailure['registration'];
}

export type HandlerResult = { ok: true; outcome: object } | { ok: false; failure: NodeFailure };

export interface JobHandler {
  run(payload: unknown, storage: JobStorage): Promise<HandlerResult>;
  /** Remove what run() stored when the hosted site will not use it. */
  discard?(outcome: object, storage: JobStorage): Promise<void>;
}

export interface ClaimedJob {
  id: string;
  kind: string;
  attempt: number;
  payload: unknown;
}

export interface NodeWorkerOptions {
  hostedUrl: string;
  token: string;
  nodeId: string;
  engines: string[];
  version: string;
  handlers: Record<string, JobHandler>;
  /**
   * Checked before each claim; false means do not take work yet. The engine
   * answers one request at a time, so after a crash it can still be busy with
   * the abandoned job, and a claim then would fail behind it. A job not
   * claimed here simply waits (or is released by the 15-minute rule).
   */
  ready?: () => Promise<boolean>;
  fetchImpl?: typeof fetch;
  /** Resolves after `ms`, or early when `signal` aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  heartbeatMs?: number;
  idleMinMs?: number;
  idleMaxMs?: number;
}

export interface NodeWorker {
  /** Finish (and report) the current job, then end the loop. */
  stop(): Promise<void>;
  /** Settles when the loop has ended. */
  done: Promise<void>;
}

class LeaseLost extends Error {}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300);
}

export function startNodeWorker(opts: NodeWorkerOptions): NodeWorker {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const heartbeatMs = opts.heartbeatMs ?? 30_000;
  const idleMinMs = opts.idleMinMs ?? 2_000;
  const idleMaxMs = opts.idleMaxMs ?? 30_000;
  const base = opts.hostedUrl.replace(/\/+$/, '');
  const stopping = new AbortController();

  async function call(path: string, body: unknown): Promise<{ status: number; body: unknown }> {
    const res = await fetchImpl(`${base}/api/internal/jobs/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const parsed = (await res.json().catch(() => null)) as unknown;
    if (res.status === 409) return { status: 409, body: parsed };
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
    return { status: res.status, body: parsed };
  }

  /** Files for one job, through the site, under that job's lease. */
  function jobStorage(lease: { nodeId: string; jobId: string; attempt: number }): JobStorage {
    const fileUrl = (key: string) => {
      const q = new URLSearchParams({ ...lease, attempt: String(lease.attempt), key });
      return `${base}/api/internal/jobs/file?${q}`;
    };
    const authorization = `Bearer ${opts.token}`;

    /** Retries network trouble and 5xx; a 4xx is an answer. */
    async function send(key: string, init: RequestInit): Promise<Response> {
      for (let attempt = 1; ; attempt++) {
        try {
          const res = await fetchImpl(fileUrl(key), init);
          if (res.status < 500 || attempt >= 3) return res;
        } catch (err) {
          if (attempt >= 3) throw err;
        }
        await sleep(idleMinMs * attempt, new AbortController().signal);
      }
    }

    return {
      async get(key): Promise<StorageObject | null> {
        const res = await send(key, { method: 'GET', headers: { authorization } });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`file read answered ${res.status}`);
        const body = Buffer.from(await res.arrayBuffer());
        return { body, contentType: res.headers.get('content-type') ?? mimeForKey(key), size: body.length };
      },
      async put(key, body, contentType) {
        const res = await send(key, {
          method: 'PUT',
          headers: { authorization, 'content-type': contentType },
          body: new Uint8Array(body),
        });
        if (!res.ok) throw new Error(`file write answered ${res.status}`);
      },
      async delete(key) {
        const res = await send(key, { method: 'DELETE', headers: { authorization } });
        if (!res.ok && res.status !== 404) throw new Error(`file delete answered ${res.status}`);
      },
    };
  }

  /** Report a result, retrying network trouble; false when the lease was lost. */
  async function report(path: 'complete' | 'fail', body: object): Promise<boolean> {
    for (let attempt = 1; ; attempt++) {
      try {
        return (await call(path, body)).status !== 409;
      } catch (err) {
        if (attempt >= 3) throw err;
        await sleep(idleMinMs * attempt, new AbortController().signal);
      }
    }
  }

  async function runJob(job: ClaimedJob): Promise<void> {
    const lease = { nodeId: opts.nodeId, jobId: job.id, attempt: job.attempt };
    const storage = jobStorage(lease);
    const handler = opts.handlers[job.kind];
    if (!handler) {
      await report('fail', {
        ...lease,
        failure: { code: 'SYNTHESIS_FAILED', message: `This node cannot run ${job.kind} jobs.`, registration: null },
      });
      return;
    }

    let lost = false;
    const beat = setInterval(() => {
      call('heartbeat', lease)
        .then((r) => {
          if (r.status === 409) lost = true;
        })
        .catch((err) => log('warn', 'node: heartbeat failed', { message: errorMessage(err) }));
    }, heartbeatMs);

    let result: HandlerResult;
    try {
      result = await handler.run(job.payload, storage);
    } catch (err) {
      // A bug or infrastructure fault on this node, not a verdict on the job:
      // let it have another attempt.
      clearInterval(beat);
      await report('fail', {
        ...lease,
        retryable: true,
        failure: { code: 'SYNTHESIS_FAILED', message: errorMessage(err), registration: null },
      });
      return;
    }
    clearInterval(beat);

    try {
      if (lost) throw new LeaseLost();
      const kept = result.ok
        ? await report('complete', { ...lease, outcome: result.outcome })
        : await report('fail', { ...lease, failure: result.failure });
      if (!kept) throw new LeaseLost();
      log('info', 'node: job reported', { id: job.id, kind: job.kind, ok: result.ok });
    } catch (err) {
      if (!(err instanceof LeaseLost)) throw err;
      // Another attempt owns the job now; this attempt's audio is never used.
      log('warn', 'node: lease lost, result discarded', { id: job.id, attempt: job.attempt });
      if (result.ok) await handler.discard?.(result.outcome, storage).catch(() => undefined);
    }
  }

  async function loop(): Promise<void> {
    let idleMs = idleMinMs;
    let engineDown = false;
    while (!stopping.signal.aborted) {
      const engineReady = opts.ready ? await opts.ready().catch(() => false) : true;
      if (engineReady === engineDown) {
        engineDown = !engineReady;
        log(engineDown ? 'warn' : 'info', engineDown ? 'node: engine not ready, not claiming' : 'node: engine ready');
      }
      if (!engineReady) {
        await sleep(idleMs, stopping.signal);
        idleMs = Math.min(idleMs * 2, idleMaxMs);
        continue;
      }

      let job: ClaimedJob | null = null;
      try {
        const res = await call('claim', { nodeId: opts.nodeId, engines: opts.engines, version: opts.version });
        job = (res.body as { job: ClaimedJob | null } | null)?.job ?? null;
      } catch (err) {
        log('warn', 'node: claim failed', { message: errorMessage(err) });
      }
      if (!job) {
        await sleep(idleMs, stopping.signal);
        idleMs = Math.min(idleMs * 2, idleMaxMs);
        continue;
      }
      idleMs = idleMinMs;
      try {
        await runJob(job);
      } catch (err) {
        // The report never got through; the lease expires and the job is retried.
        log('error', 'node: job report failed', { id: job.id, message: errorMessage(err) });
      }
    }
  }

  const done = loop();
  return {
    done,
    async stop() {
      stopping.abort();
      await done;
    },
  };
}

/** The generation handler: synthesizeForJob, with stored audio deleted when unused. */
async function generationHandler(): Promise<JobHandler> {
  const { synthesizeForJob } = await import('./services/generation-job');
  return {
    async run(payload, storage) {
      const result = await synthesizeForJob(payload as Parameters<typeof synthesizeForJob>[0], storage);
      if (result.ok) {
        const { ok: _ok, ...outcome } = result;
        return { ok: true, outcome };
      }
      const { ok: _ok, ...failure } = result;
      return { ok: false, failure };
    },
    async discard(outcome, storage) {
      await storage.delete((outcome as GenerationOutcome).storageKey);
    },
  };
}

/** The sample check: validateSampleForJob, with a stored normalized WAV deleted when unused. */
async function sampleValidationHandler(): Promise<JobHandler> {
  const { validateSampleForJob } = await import('./services/sample-validation');
  return {
    async run(payload, storage) {
      const { ok: _ok, ...outcome } = await validateSampleForJob(
        payload as Parameters<typeof validateSampleForJob>[0],
        storage
      );
      return { ok: true, outcome };
    },
    async discard(outcome, storage) {
      const key = (outcome as { normalizedStorageKey?: string | null }).normalizedStorageKey;
      if (key) await storage.delete(key);
    },
  };
}

/** Start the node from VOCLONE_HOSTED_URL / GENERATION_NODE_TOKEN; throws when misconfigured. */
export async function startNodeWorkerFromEnv(): Promise<NodeWorker> {
  const hostedUrl = env.VOCLONE_HOSTED_URL.trim();
  if (!/^https?:\/\//.test(hostedUrl)) {
    throw new Error('VOCLONE_NODE_ROLE=worker needs VOCLONE_HOSTED_URL (the hosted site, e.g. https://voxclone.example).');
  }
  if (!env.GENERATION_NODE_TOKEN) {
    throw new Error('VOCLONE_NODE_ROLE=worker needs GENERATION_NODE_TOKEN (the same value the hosted site has).');
  }
  const { getProvider, listAvailableEngines } = await import('./providers');
  const nodeId = (env.VOCLONE_NODE_ID || hostname()).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 64) || 'node';
  const engines = listAvailableEngines()
    .filter((e) => e.available)
    .map((e) => e.id);
  log('info', 'node: generation node starting', { nodeId, hostedUrl, engines });
  return startNodeWorker({
    hostedUrl,
    token: env.GENERATION_NODE_TOKEN,
    nodeId,
    engines,
    version: RELEASE.version,
    handlers: { generation: await generationHandler(), sample_validation: await sampleValidationHandler() },
    ready: async () => {
      const provider = getProvider();
      return provider.health ? (await provider.health()).ok : true;
    },
  });
}
