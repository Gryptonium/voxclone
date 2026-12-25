import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from './env';

/**
 * Signed, expiring URLs for private audio. The token binds a storage key to a
 * user id and an expiry; the /api/storage route verifies the signature, the
 * expiry, and that the session user matches before streaming.
 */

export interface SignedPayload {
  key: string;
  userId: string;
  exp: number;
}

function signature(payload: SignedPayload): string {
  return createHmac('sha256', env.JWT_SECRET)
    .update(`${payload.key}|${payload.userId}|${payload.exp}`)
    .digest('hex');
}

export function buildSignedUrl(
  path: string,
  key: string,
  userId: string,
  ttlSeconds = 15 * 60,
  opts?: { download?: boolean; filename?: string }
): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const params = new URLSearchParams({
    k: key,
    uid: userId,
    exp: String(exp),
    sig: signature({ key, userId, exp }),
  });
  if (opts?.download) {
    params.set('download', '1');
    if (opts.filename) params.set('filename', opts.filename);
  }
  return `${path}?${params.toString()}`;
}

export function verifySignedUrl(params: {
  k?: string | null;
  uid?: string | null;
  exp?: string | null;
  sig?: string | null;
}): SignedPayload | null {
  const { k, uid, exp, sig } = params;
  if (!k || !uid || !exp || !sig) return null;
  const expNumber = Number(exp);
  if (!Number.isFinite(expNumber) || expNumber < Math.floor(Date.now() / 1000)) return null;

  const expected = signature({ key: k, userId: uid, exp: expNumber });
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return null;
  if (!timingSafeEqual(a, b)) return null;
  return { key: k, userId: uid, exp: expNumber };
}
