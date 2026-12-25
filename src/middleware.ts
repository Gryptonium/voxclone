import { NextResponse, type NextRequest } from 'next/server';
import { jwtVerify } from 'jose';
import { SESSION_COOKIE, SESSION_ISSUER, SESSION_AUDIENCE } from '@/lib/session-constants';

/**
 * Middleware provides UX-level route protection (redirects). Every API route
 * also enforces authorization server-side, so this is never the security
 * boundary on its own.
 */
const PROTECTED_PAGES = ['/dashboard', '/studio', '/history', '/settings', '/voices', '/admin', '/editor'];
const PUBLIC_API = [
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/csrf',
  // M19A: Google OAuth start (creates a sealed transaction + redirects) and
  // callback (Google's server-to-server browser redirect) must be reachable
  // without a session; the flow is protected by state/PKCE/nonce instead.
  '/api/auth/google/start',
  '/api/auth/google/callback',
  '/api/abuse',
  '/api/config',
  '/api/provider/health',
  // M19b: the generation node's jobs API authenticates with its bearer token
  // (src/lib/node-auth.ts), never a session.
  '/api/internal/jobs',
];

/**
 * M19b: VOCLONE_SITE_PASSWORD keeps a published site private while it is being
 * tested: everything answers with the browser's password prompt until the
 * password is given (any username). The generation node's routes are exempt —
 * they carry their own bearer token in the same header. Empty: no prompt.
 */
function siteLocked(req: NextRequest): boolean {
  const password = process.env.VOCLONE_SITE_PASSWORD ?? '';
  if (!password || req.nextUrl.pathname.startsWith('/api/internal/jobs')) return false;
  const header = req.headers.get('authorization') ?? '';
  if (!header.startsWith('Basic ')) return true;
  let presented = '';
  try {
    const decoded = atob(header.slice('Basic '.length));
    presented = decoded.slice(decoded.indexOf(':') + 1);
  } catch {
    return true;
  }
  // No early exit on the first differing character.
  let difference = presented.length ^ password.length;
  for (let i = 0; i < password.length; i++) {
    difference |= password.charCodeAt(i) ^ presented.charCodeAt(i % (presented.length || 1));
  }
  return difference !== 0;
}

async function isAuthenticated(req: NextRequest): Promise<boolean> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return false;
  const secret = new TextEncoder().encode(process.env.JWT_SECRET ?? '');
  if (secret.byteLength === 0) return false;
  try {
    await jwtVerify(token, secret, { issuer: SESSION_ISSUER, audience: SESSION_AUDIENCE });
    return true;
  } catch {
    return false;
  }
}

export async function middleware(req: NextRequest) {
  if (siteLocked(req)) {
    return new NextResponse('This site is private.', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Basic realm="VoxClone Studio", charset="UTF-8"' },
    });
  }

  const { pathname } = req.nextUrl;
  const authed = await isAuthenticated(req);

  if (pathname.startsWith('/api')) {
    const isPublic = PUBLIC_API.some((p) => pathname === p || pathname.startsWith(`${p}/`));
    if (!isPublic && !authed) {
      return NextResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'You must be signed in.' } }, { status: 401 });
    }
    return NextResponse.next();
  }

  const isProtectedPage = PROTECTED_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (isProtectedPage && !authed) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    url.searchParams.set('next', pathname);
    return NextResponse.redirect(url);
  }

  if ((pathname === '/login' || pathname === '/register') && authed) {
    const url = req.nextUrl.clone();
    url.pathname = '/dashboard';
    url.search = '';
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  // Every page, so the site password covers the public ones too; the route
  // checks above only act on the paths they list.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
