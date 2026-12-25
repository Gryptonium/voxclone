import { getSessionUser } from '@/lib/auth';
import { handle } from '@/lib/api';
import { verifySignedUrl } from '@/lib/signed-url';
import { getStorage, sanitizeFilename, type ByteRange } from '@/lib/storage';
import { ApiError } from '@/lib/errors';

export const runtime = 'nodejs';

/**
 * Private audio delivery.
 * - Requires a valid HMAC-signed URL (built by the API, expires in 15 min).
 * - Requires the session user to match the signed user id.
 * - Requires the storage key to live in the user's own namespace.
 * - Drivers that can presign (S3) redirect to a fresh presigned URL; the
 *   others (local disk, the hosted R2 binding) stream the file with HTTP
 *   Range support so players can seek. Only the requested range is read.
 */
export async function GET(req: Request) {
  return handle(async () => {
    const url = new URL(req.url);
    const payload = verifySignedUrl({
      k: url.searchParams.get('k'),
      uid: url.searchParams.get('uid'),
      exp: url.searchParams.get('exp'),
      sig: url.searchParams.get('sig'),
    });
    if (!payload) throw new ApiError(403, 'INVALID_SIGNED_URL', 'This link is invalid or has expired. Request a new one.');

    const session = await getSessionUser();
    if (!session || session.id !== payload.userId) {
      throw new ApiError(403, 'FORBIDDEN', 'You are not allowed to access this audio.');
    }
    if (!payload.key.startsWith(`users/${payload.userId}/`)) {
      throw new ApiError(403, 'FORBIDDEN', 'Access denied.');
    }

    const storage = getStorage();
    const presigned = await storage.presign(payload.key, {
      expiresInSeconds: 60,
      download: url.searchParams.get('download') === '1',
      filename: url.searchParams.get('filename') ?? undefined,
    });
    if (presigned) return Response.redirect(presigned, 302);

    // Same parsing as before: a malformed header is ignored (full body), and
    // an empty start means 0.
    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '');
    const range: ByteRange | undefined = match
      ? { start: match[1] ? parseInt(match[1], 10) : 0, end: match[2] ? parseInt(match[2], 10) : undefined }
      : undefined;

    const object = await storage.get(payload.key, range);
    if (!object) throw new ApiError(404, 'NOT_FOUND', 'Audio not found.');

    const download = url.searchParams.get('download') === '1';
    const filename = url.searchParams.get('filename') ?? payload.key.split('/').pop() ?? 'audio';
    const disposition = download ? `attachment; filename="${sanitizeFilename(filename)}"` : 'inline';

    const total = object.size;
    const baseHeaders: Record<string, string> = {
      'Content-Type': object.contentType,
      'Content-Disposition': disposition,
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'X-AI-Generated': 'true',
      'Cache-Control': 'private, max-age=60',
    };

    if (range) {
      if (!object.range) {
        return new Response(null, { status: 416, headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` } });
      }
      const { start, end } = object.range;
      return new Response(new Uint8Array(object.body), {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(object.body.length),
        },
      });
    }

    return new Response(new Uint8Array(object.body), {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(total) },
    });
  });
}
