import { handle, json, noContent } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { internalJobsRequest, leaseSchema } from '@/lib/internal-jobs-api';
import { getJob } from '@/lib/job-queue';
import { assertFileAccess, MAX_JOB_FILE_BYTES } from '@/lib/job-settle';
import { getStorage, mimeForKey } from '@/lib/storage';

export const runtime = 'nodejs';

/**
 * /api/internal/jobs/file — the generation node's storage, through the site.
 * The bucket belongs to the hosted site, so the node holds no storage
 * credentials: it reads a job's input and writes its output here, and only
 * for a job it currently holds the lease on (delete is the exception: a node
 * that lost its lease cleans up its own unused output).
 */
function fileRequest(req: Request) {
  const db = internalJobsRequest(req);
  const url = new URL(req.url);
  const lease = leaseSchema.parse({
    nodeId: url.searchParams.get('nodeId'),
    jobId: url.searchParams.get('jobId'),
    attempt: Number(url.searchParams.get('attempt')),
  });
  const key = url.searchParams.get('key') ?? '';
  return { db, lease, key };
}

async function jobFor(db: ReturnType<typeof internalJobsRequest>, jobId: string) {
  const job = await getJob(db, jobId);
  if (!job) throw new ApiError(404, 'NOT_FOUND', 'Job not found.');
  return job;
}

export async function GET(req: Request) {
  return handle(async () => {
    const { db, lease, key } = fileRequest(req);
    assertFileAccess(await jobFor(db, lease.jobId), lease, key, 'read');
    const object = await getStorage().get(key);
    if (!object) throw new ApiError(404, 'NOT_FOUND', 'File not found.');
    return new Response(new Uint8Array(object.body), {
      status: 200,
      headers: { 'Content-Type': object.contentType, 'Content-Length': String(object.body.length) },
    });
  });
}

export async function PUT(req: Request) {
  return handle(async () => {
    const { db, lease, key } = fileRequest(req);
    const job = await jobFor(db, lease.jobId);
    assertFileAccess(job, lease, key, 'write');
    const body = Buffer.from(await req.arrayBuffer());
    if (body.length === 0) throw new ApiError(400, 'EMPTY_FILE', 'The file is empty.');
    if (body.length > MAX_JOB_FILE_BYTES) throw new ApiError(413, 'FILE_TOO_LARGE', 'The file is too large.');
    await getStorage().put(key, body, mimeForKey(key), {
      'x-ai-generated': job.kind === 'generation' ? 'true' : 'false',
    });
    return json({ ok: true, sizeBytes: body.length });
  });
}

export async function DELETE(req: Request) {
  return handle(async () => {
    const { db, lease, key } = fileRequest(req);
    assertFileAccess(await jobFor(db, lease.jobId), lease, key, 'discard');
    await getStorage().delete(key);
    return noContent();
  });
}
