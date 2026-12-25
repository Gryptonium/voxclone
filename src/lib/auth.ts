import 'server-only';
import { cookies } from 'next/headers';
import { SignJWT, jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';
import { randomBytes, randomUUID } from 'node:crypto';
import type { User } from '@prisma/client';
import { SESSION_COOKIE, CSRF_COOKIE, SESSION_ISSUER, SESSION_AUDIENCE } from './constants';
import { env } from './env';
import { ApiError } from './errors';
import { prisma } from './db';

const secret = () => new TextEncoder().encode(env.JWT_SECRET);

// ---------------------------------------------------------------- passwords
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string | null): Promise<boolean> {
  // Null hash = the account has no password (M19A Google-only users).
  // Returning false keeps bcrypt from ever receiving null and makes every
  // credential check treat a passwordless account as a non-match — the
  // callers then fall through to their existing generic failure paths.
  return hash !== null && bcrypt.compare(password, hash);
}

// ---------------------------------------------------------------- sessions
export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

export async function createSessionToken(user: SessionUser): Promise<string> {
  return new SignJWT({ email: user.email, name: user.name })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setJti(randomUUID())
    .setIssuedAt()
    .setIssuer(SESSION_ISSUER)
    .setAudience(SESSION_AUDIENCE)
    .setExpirationTime(`${env.SESSION_TTL_DAYS}d`)
    .sign(secret());
}

export async function verifySessionToken(token: string): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, secret(), {
      issuer: SESSION_ISSUER,
      audience: SESSION_AUDIENCE,
    });
    if (!payload.sub) return null;
    return {
      id: payload.sub,
      email: String(payload.email ?? ''),
      name: String(payload.name ?? ''),
    };
  } catch {
    return null;
  }
}

const cookieOpts = () => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: env.NODE_ENV === 'production',
  path: '/',
});

export async function createSession(user: SessionUser): Promise<string> {
  const token = await createSessionToken(user);
  (await cookies()).set(SESSION_COOKIE, token, {
    ...cookieOpts(),
    maxAge: env.SESSION_TTL_DAYS * 24 * 60 * 60,
  });
  return token;
}

export async function clearSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function getSessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

/** True when the user holds the `admin` role (used to lift usage limits). */
export async function userIsAdmin(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  return user?.role === 'admin';
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const token = await getSessionToken();
  if (!token) return null;
  return verifySessionToken(token);
}

/** Resolve the authenticated user, throwing 401 when missing/inactive. */
export async function requireUser(): Promise<{ session: SessionUser; dbUser: User }> {
  const session = await getSessionUser();
  if (!session) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in to do that.');
  const dbUser = await prisma.user.findUnique({ where: { id: session.id } });
  if (!dbUser || dbUser.deletedAt) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Your account is no longer active. Please sign in again.');
  }
  return { session, dbUser };
}

// ---------------------------------------------------------------- CSRF
/**
 * Double-submit CSRF token: a non-httpOnly cookie is compared to an
 * `X-CSRF-Token` request header on state-changing requests. Combined with
 * SameSite=Lax cookies and an origin check, this blocks cross-site requests.
 */
export async function rotateCsrfToken(): Promise<string> {
  const token = randomBytes(24).toString('hex');
  (await cookies()).set(CSRF_COOKIE, token, {
    ...cookieOpts(),
    httpOnly: false,
    maxAge: 7 * 24 * 60 * 60,
  });
  return token;
}

export async function getCsrfToken(): Promise<string | undefined> {
  return (await cookies()).get(CSRF_COOKIE)?.value;
}

export async function assertCsrf(req: Request): Promise<void> {
  const header = req.headers.get('x-csrf-token');
  const cookieToken = await getCsrfToken();
  if (!header || !cookieToken || header !== cookieToken) {
    throw new ApiError(403, 'CSRF_FAILED', 'Invalid CSRF token. Refresh the page and try again.');
  }
  // Origin check (defense in depth).
  const origin = req.headers.get('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const host = req.headers.get('host');
      const expectedHost = host ?? new URL(env.APP_URL).host;
      if (originHost !== expectedHost) {
        throw new ApiError(403, 'CSRF_FAILED', 'Cross-origin request rejected.');
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError(403, 'CSRF_FAILED', 'Invalid origin header.');
    }
  }
}
