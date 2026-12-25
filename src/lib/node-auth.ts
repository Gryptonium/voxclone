import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';
import { env } from './env';
import { ApiError } from './errors';

// ===========================================================================
// M19b — GENERATION NODE AUTHENTICATION
//
// The node presents `Authorization: Bearer <GENERATION_NODE_TOKEN>` on the
// four /api/internal/jobs/* routes and nowhere else; those routes accept
// nothing else (a user session there is just a request without the token).
// Both sides are hashed first so the constant-time compare always sees equal
// lengths and the token's length is not leaked by timing. Failures are a
// bare 401 — no hint whether the token is missing, wrong, or unset.
// ===========================================================================

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function requireNodeToken(req: Request): void {
  const expected = env.GENERATION_NODE_TOKEN;
  const header = req.headers.get('authorization') ?? '';
  const presented = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  // An unset token disables the API; the compare still runs so timing does not
  // reveal that either.
  const match = timingSafeEqual(digest(presented), digest(expected || '\0unset'));
  if (!expected || !presented || !match) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Unauthorized.');
  }
}
