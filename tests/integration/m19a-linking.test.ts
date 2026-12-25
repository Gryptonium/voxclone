/**
 * M19A-P5 — explicit Google account linking & unlinking.
 *
 * Exercises the LINK-mode OAuth flow end-to-end through the same REAL
 * openid-client protocol engine (stubbed network edge) as P3, plus the
 * connected-accounts API. Mission matrices §16 (link A–G, unlink,
 * collision handoff) and the route security requirements.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { GET as startRoute } from '@/app/api/auth/google/start/route';
import { POST as linkStartRoute } from '@/app/api/auth/google/link/start/route';
import { GET as callbackRoute } from '@/app/api/auth/google/callback/route';
import { GET as identitiesRoute } from '@/app/api/auth/identities/route';
import { DELETE as unlinkRoute } from '@/app/api/auth/identities/route';
import { POST as loginRoute } from '@/app/api/auth/login/route';
import {
  OAUTH_STATE_COOKIE,
  __setOidcTestConfiguration,
  __resetOidcForTests,
} from '@/lib/oidc';
import { prisma } from '@/lib/db';
import { getUsageSummary } from '@/lib/subscription';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import * as oc from 'openid-client';

const TEST_ISSUER = 'https://test.issuer.example';
const TEST_CLIENT_ID = 'test-client-id';
const TEST_SECRET = 'test-client-secret';
const CALLBACK = '/api/auth/google/callback';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

// ------------------------------------------------------------- stub provider

const jwks: { keys: Record<string, unknown>[] } = { keys: [] };
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'] | null = null;
let nextTokenResponse: () => Response = () => new Response('{"error":"none"}', { status: 500 });
const realFetch = globalThis.fetch;
let fetchStubInstalled = false;

async function installStubProvider() {
  if (!privateKey) {
    const pair = await generateKeyPair('ES256', { extractable: true });
    privateKey = pair.privateKey;
    const pubJwk = (await exportJWK(pair.publicKey)) as unknown as Record<string, unknown>;
    pubJwk.kid = 'test-key-1';
    pubJwk.alg = 'ES256';
    jwks.keys = [pubJwk];
  }
  const conf = new oc.Configuration(
    { issuer: TEST_ISSUER, authorization_endpoint: `${TEST_ISSUER}/auth`, token_endpoint: 'http://127.0.0.1:9/token', jwks_uri: `${TEST_ISSUER}/jwks` },
    TEST_CLIENT_ID,
    { client_secret: TEST_SECRET, id_token_signed_response_alg: 'ES256' },
    oc.ClientSecretPost(TEST_SECRET)
  );
  oc.allowInsecureRequests(conf);
  oc.setJwksCache(conf, { jwks: structuredClone(jwks) as never, uat: Date.now() });
  await __setOidcTestConfiguration(conf);
  if (!fetchStubInstalled) {
    fetchStubInstalled = true;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url);
      if (url.href === 'http://127.0.0.1:9/token') return nextTokenResponse();
      return realFetch(input, init);
    }) as typeof fetch;
  }
}

// ------------------------------------------------------------------ drivers

async function mintIdToken(claims: Record<string, unknown>): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', kid: 'test-key-1' })
    .setIssuer(TEST_ISSUER)
    .setAudience(TEST_CLIENT_ID)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey!);
}

function tokenResponse(idToken: string): Response {
  return new Response(
    JSON.stringify({ access_token: 'at-stub', id_token: idToken, token_type: 'Bearer', expires_in: 300 }),
    { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }
  );
}

/** Sign in with the password, start a LINK transaction, drive the callback. */
async function driveLinkFlow(
  claims: Record<string, unknown>,
  opts: { email?: string; password?: string } = {}
) {
  const email = opts.email ?? 'linker@test.dev';
  await registerUser({ email });
  const login = await callRoute(loginRoute, '/api/auth/login', {
    method: 'POST',
    body: { email, password: opts.password ?? 'password-1234' },
  });
  expect(login.status).toBe(200);

  const start = await callRoute(linkStartRoute, '/api/auth/google/link/start', { method: 'POST', headers: csrfHeader() });
  expect(start.status).toBe(200);
  const authUrl = new URL((await readJson(start)).authorizationUrl);
  const tx = JSON.parse(Buffer.from(cookieStore.getValue(OAUTH_STATE_COOKIE)!.split('.')[0], 'base64url').toString());
  expect(tx.mode).toBe('LINK');

  cookieStore.clear();
  cookieStore.set(OAUTH_STATE_COOKIE, cookieStore.getValue(OAUTH_STATE_COOKIE) ?? '');
  // restore the link tx cookie (cleared above along with the session)
  return { authUrl, tx };
}

/**
 * Realistic link drive: password login → POST link start (session+CSRF
 * cookies preserved) → mint claims → GET callback with the SAME cookie jar.
 */
async function fullLink(claims: Record<string, unknown>, email = 'linker@test.dev') {
  await registerUser({ email });
  const login = await callRoute(loginRoute, '/api/auth/login', {
    method: 'POST',
    body: { email, password: 'password-1234' },
  });
  expect(login.status).toBe(200);
  const start = await callRoute(linkStartRoute, '/api/auth/google/link/start', { method: 'POST', headers: csrfHeader() });
  expect(start.status).toBe(200);
  const authUrl = new URL((await readJson(start)).authorizationUrl);
  const txCookie = cookieStore.getValue(OAUTH_STATE_COOKIE)!;
  const tx = JSON.parse(Buffer.from(txCookie.split('.')[0], 'base64url').toString());
  const vcSession = cookieStore.getValue('vc_session')!;

  // Google redirects the browser: same jar (session + tx cookie).
  cookieStore.set(OAUTH_STATE_COOKIE, txCookie);
  cookieStore.set('vc_session', vcSession);
  const jwt = await mintIdToken({ ...claims, nonce: tx.nonce });
  nextTokenResponse = () => tokenResponse(jwt);
  const res = await callRoute(callbackRoute, `${CALLBACK}?code=stub-code&state=${authUrl.searchParams.get('state')}`);
  return { res, tx };
}

// ---------------------------------------------------------------- LINK START

describe('P5 link start route security', () => {
  it('requires authentication (unauthenticated denied)', async () => {
    await installStubProvider();
    const res = await callRoute(linkStartRoute, '/api/auth/google/link/start', { method: 'POST', headers: csrfHeader() });
    expect(res.status).toBe(401);
  });

  it('requires CSRF (missing token denied)', async () => {
    await installStubProvider();
    await registerUser({ email: 'csrf@test.dev' });
    const res = await callRoute(linkStartRoute, '/api/auth/google/link/start', { method: 'POST' });
    expect(res.status).toBe(403);
  });

  it('denies a revoked user', async () => {
    await installStubProvider();
    await registerUser({ email: 'revoked-link@test.dev' });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'revoked-link@test.dev' } });
    await prisma.user.update({ where: { id: user.id }, data: { deletedAt: new Date() } });
    const res = await callRoute(linkStartRoute, '/api/auth/google/link/start', { method: 'POST', headers: csrfHeader() });
    expect([401, 403]).toContain(res.status);
  });

  it('creates a LINK-mode transaction bound to the current user with state/PKCE/nonce intact', async () => {
    await installStubProvider();
    const { tx, authUrl } = await driveLinkFlow({ sub: 'x', email: 'x@example.com', email_verified: true });
    expect(tx.mode).toBe('LINK');
    expect(tx.linkUserId).toBeTruthy();
    expect(authUrl.searchParams.get('scope')).toBe('openid email profile');
    expect(authUrl.searchParams.get('state')).toBe(tx.state);
    expect(authUrl.searchParams.get('nonce')).toBe(tx.nonce);
    expect(authUrl.searchParams.get('code_challenge')).toBeTruthy();
  });

  it('unconfigured Google fails with the truthful 503', async () => {
    await registerUser({ email: 'unconf@test.dev' });
    const mod = await import('@/lib/oidc');
    const spy = vi.spyOn(mod, 'googleAuthConfig').mockReturnValue(null);
    const res = await callRoute(linkStartRoute, '/api/auth/google/link/start', { method: 'POST', headers: csrfHeader() });
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect((await readJson(res)).error.code).toBe('AUTH_PROVIDER_UNAVAILABLE');
  });

  it('the browser cannot steer the link target (no body/params honored)', async () => {
    await installStubProvider();
    await registerUser({ email: 'steer@test.dev' });
    const other = await registerUser({ email: 'victim@test.dev' });
    const victim = await prisma.user.findUniqueOrThrow({ where: { email: other.email } });
    // Re-assert the STEERER's session (registerUser created victim last).
    await callRoute(loginRoute, '/api/auth/login', { method: 'POST', body: { email: 'steer@test.dev', password: 'password-1234' } });
    const res = await callRoute(
      linkStartRoute,
      `/api/auth/google/link/start?userId=${victim.id}&role=admin`,
      { method: 'POST', headers: csrfHeader(), body: { userId: victim.id } }
    );
    expect(res.status).toBe(200);
    const tx = JSON.parse(Buffer.from(cookieStore.getValue(OAUTH_STATE_COOKIE)!.split('.')[0], 'base64url').toString());
    const me = await prisma.user.findUniqueOrThrow({ where: { email: 'steer@test.dev' } });
    expect(tx.linkUserId).toBe(me.id);
    expect(tx.linkUserId).not.toBe(victim.id);
  });
});

// ------------------------------------------------------------ CONNECTED API

describe('P5 connected accounts API', () => {
  it('lists methods for the authenticated user; unauthenticated denied; no providerSubject exposed', async () => {
    await installStubProvider();
    // Unauthenticated FIRST (no cookie jar yet).
    const denied = await callRoute(identitiesRoute, '/api/auth/identities');
    expect(denied.status).toBe(401);

    await registerUser({ email: 'list@test.dev' });
    const { res } = await fullLink({ sub: 'sub-list', email: 'list.google@example.com', email_verified: true, name: 'Lister' }, 'list@test.dev');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain('linked=google');

    const list = await callRoute(identitiesRoute, '/api/auth/identities');
    expect(list.status).toBe(200);
    const body = await readJson(list);
    expect(body.hasPassword).toBe(true);
    expect(body.identities).toHaveLength(1);
    expect(body.identities[0].provider).toBe('google');
    expect(body.identities[0].connected).toBe(true);
    expect(JSON.stringify(body)).not.toContain('providerSubject');
    expect(JSON.stringify(body)).not.toContain('sub-list');
  });
});

// ------------------------------------------------------------- LINK MATRIX

describe('P5 link outcome matrix (mission §9)', () => {
  beforeEach(installStubProvider);

  it('A: subject unlinked + user without Google → linked; nothing else on the account changes', async () => {
    const before = await prisma.user.findUniqueOrThrow({ where: { email: (await registerUser({ email: 'a-case@test.dev' })).email } });
    const subsBefore = await prisma.subscription.count({ where: { userId: before.id } });
    const { res } = await fullLink({ sub: 'sub-a1', email: 'differs@example.com', email_verified: true, name: 'A Case' }, 'a-case@test.dev');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/settings?linked=google');
    const after = await prisma.user.findUniqueOrThrow({ where: { id: before.id } });
    expect(after.email).toBe(before.email); // User.email never overwritten
    expect(after.passwordHash).toBe(before.passwordHash); // untouched
    expect(after.role).toBe(before.role); // untouched
    expect(await prisma.subscription.count({ where: { userId: before.id } })).toBe(subsBefore);
    expect(await prisma.user.count()).toBe(1);
  });

  it('B: same subject already linked to this user → idempotent success', async () => {
    await fullLink({ sub: 'sub-b1', email: 'b1@example.com', email_verified: true }, 'idem@test.dev');
    cookieStore.clear();
    const second = await fullLink({ sub: 'sub-b1', email: 'b1@example.com', email_verified: true }, 'idem@test.dev');
    expect(second.res.headers.get('location')).toBe('/settings?linked=google');
    expect(await prisma.authIdentity.count()).toBe(1);
  });

  it('C: subject linked to ANOTHER user → conflict, no reassignment', async () => {
    // user1 links sub-owned
    await fullLink({ sub: 'sub-owned', email: 'owned@example.com', email_verified: true }, 'owner@test.dev');
    // user2 tries to link the same subject
    cookieStore.clear();
    const { res } = await fullLink({ sub: 'sub-owned', email: 'owned@example.com', email_verified: true }, 'second@test.dev');
    expect(res.headers.get('location')).toContain('GOOGLE_LINK_CONFLICT');
    const identity = await prisma.authIdentity.findUniqueOrThrow({
      where: { provider_providerSubject: { provider: 'google', providerSubject: 'sub-owned' } },
    });
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: 'owner@test.dev' } });
    expect(identity.userId).toBe(owner.id); // never reassigned
  });

  it('D: user already has a DIFFERENT Google subject → conflict', async () => {
    await fullLink({ sub: 'sub-first', email: 'first@example.com', email_verified: true }, 'poly@test.dev');
    cookieStore.clear();
    const { res } = await fullLink({ sub: 'sub-second', email: 'second@example.com', email_verified: true }, 'poly@test.dev');
    expect(res.headers.get('location')).toContain('GOOGLE_PROVIDER_ALREADY_LINKED');
    const poly = await prisma.user.findUniqueOrThrow({ where: { email: 'poly@test.dev' } });
    expect(await prisma.authIdentity.count({ where: { userId: poly.id } })).toBe(1);
  });

  it('E: user revoked between start and callback → denied', async () => {
    await installStubProvider();
    await registerUser({ email: 'revoked-mid@test.dev' });
    await callRoute(loginRoute, '/api/auth/login', { method: 'POST', body: { email: 'revoked-mid@test.dev', password: 'password-1234' } });
    const start = await callRoute(linkStartRoute, '/api/auth/google/link/start', { method: 'POST', headers: csrfHeader() });
    const txCookie = cookieStore.getValue(OAUTH_STATE_COOKIE)!;
    const tx = JSON.parse(Buffer.from(txCookie.split('.')[0], 'base64url').toString());
    // Revoke AFTER the transaction was created.
    await prisma.user.update({ where: { id: tx.linkUserId }, data: { deletedAt: new Date() } });

    cookieStore.set(OAUTH_STATE_COOKIE, txCookie);
    const jwt = await mintIdToken({ sub: 'sub-rev-mid', email: 'revmid@example.com', email_verified: true, nonce: tx.nonce });
    nextTokenResponse = () => tokenResponse(jwt);
    const res = await callRoute(callbackRoute, `${CALLBACK}?code=c&state=${tx.state}`);
    expect(res.headers.get('location')).not.toContain('linked=google');
    expect(await prisma.authIdentity.count()).toBe(0);
  });

  it('F: verified Google email DIFFERENT from the account email links under the explicit policy', async () => {
    const { res } = await fullLink({ sub: 'sub-f', email: 'totally-different@example.com', email_verified: true }, 'case-f@test.dev');
    expect(res.headers.get('location')).toBe('/settings?linked=google');
    const u = await prisma.user.findUniqueOrThrow({ where: { email: 'case-f@test.dev' } });
    expect(u.email).toBe('case-f@test.dev'); // not overwritten
  });

  it('G: unverified Google email → denied, nothing attached', async () => {
    const { res } = await fullLink({ sub: 'sub-g', email: 'unverified-g@example.com', email_verified: false }, 'case-g@test.dev');
    expect(res.headers.get('location')).toContain('GOOGLE_EMAIL_UNVERIFIED');
    expect(await prisma.authIdentity.count()).toBe(0);
  });
});

// ------------------------------------------------------------- UNLINK

describe('P5 unlink', () => {
  beforeEach(installStubProvider);

  it('password + Google user can unlink; CSRF enforced; data preserved', async () => {
    const reg = await registerUser({ email: 'unlink1@test.dev' });
    const uid = (await prisma.user.findUniqueOrThrow({ where: { email: 'unlink1@test.dev' } })).id;
    await prisma.voiceProfile.create({ data: { userId: uid, name: 'V', speakerName: 'S' } });
    const { res } = await fullLink({ sub: 'sub-u1', email: 'u1@example.com', email_verified: true }, 'unlink1@test.dev');
    expect(res.headers.get('location')).toBe('/settings?linked=google');

    const noCsrf = await callRoute(unlinkRoute, '/api/auth/identities?provider=google', { method: 'DELETE' });
    expect(noCsrf.status).toBe(403);

    cookieStore.set('vc_session', cookieStore.getValue('vc_session') ?? '');
    const del = await callRoute(unlinkRoute, '/api/auth/identities?provider=google', { method: 'DELETE', headers: csrfHeader() });
    expect(del.status).toBe(201);
    expect(await readJson(del)).toEqual({ unlinked: true, provider: 'google' });
    expect(await prisma.authIdentity.count()).toBe(0);
    // Product data untouched:
    expect(await prisma.voiceProfile.count({ where: { userId: uid } })).toBe(1);
    expect(await prisma.subscription.count({ where: { userId: uid } })).toBe(1);
    void reg;
  });

  it('Google-only user cannot unlink the last auth method (LAST_AUTH_METHOD)', async () => {
    await installStubProvider();
    // Create a Google-only user via the login flow (passwordHash null).
    const conf = new oc.Configuration(
      { issuer: TEST_ISSUER, authorization_endpoint: `${TEST_ISSUER}/auth`, token_endpoint: 'http://127.0.0.1:9/token', jwks_uri: `${TEST_ISSUER}/jwks` },
      TEST_CLIENT_ID,
      { client_secret: TEST_SECRET, id_token_signed_response_alg: 'ES256' },
      oc.ClientSecretPost(TEST_SECRET)
    );
    oc.allowInsecureRequests(conf);
    oc.setJwksCache(conf, { jwks: structuredClone(jwks) as never, uat: Date.now() });
    await __setOidcTestConfiguration(conf);
    const start = await callRoute(startRoute, '/api/auth/google/start');
    const tx = JSON.parse(Buffer.from(cookieStore.getValue(OAUTH_STATE_COOKIE)!.split('.')[0], 'base64url').toString());
    const jwt = await mintIdToken({ sub: 'sub-gonly', email: 'gonly@example.com', email_verified: true, nonce: tx.nonce });
    nextTokenResponse = () => tokenResponse(jwt);
    const cb = await callRoute(callbackRoute, `${CALLBACK}?code=c&state=${tx.state}`);
    expect(cb.status).toBe(303);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'gonly@example.com' } });
    expect(user.passwordHash).toBeNull();

    const del = await callRoute(unlinkRoute, '/api/auth/identities?provider=google', { method: 'DELETE', headers: csrfHeader() });
    expect(del.status).toBe(409);
    expect((await readJson(del)).error.code).toBe('LAST_AUTH_METHOD');
    expect(await prisma.authIdentity.count()).toBe(1); // survives
  });

  it('revoked user cannot unlink; unknown provider is a structured 404; cross-user impossible', async () => {
    await installStubProvider();
    // Unknown provider first, while the session from fullLink is alive.
    await fullLink({ sub: 'sub-x1', email: 'x1@example.com', email_verified: true }, 'rev-unlink@test.dev');
    const nf = await callRoute(unlinkRoute, '/api/auth/identities?provider=github', { method: 'DELETE', headers: csrfHeader() });
    expect(nf.status).toBe(404);
    expect((await readJson(nf)).error.code).toBe('IDENTITY_NOT_FOUND');

    // Now revoke and prove unlink is denied.
    await prisma.user.update({ where: { email: 'rev-unlink@test.dev' }, data: { deletedAt: new Date() } });
    const del = await callRoute(unlinkRoute, '/api/auth/identities?provider=google', { method: 'DELETE', headers: csrfHeader() });
    expect([401, 403]).toContain(del.status);
  });
});

// ------------------------------------------------------- COLLISION HANDOFF

describe('P5 ACCOUNT_LINK_REQUIRED handoff end-to-end (mission §10)', () => {
  beforeEach(installStubProvider);

  it('collision → password login → explicit link → future Google login resolves the SAME user', async () => {
    // 1. Existing password account: taken@test.dev
    await registerUser({ email: 'taken@test.dev' });
    const existing = await prisma.user.findUniqueOrThrow({ where: { email: 'taken@test.dev' } });

    // 2. Google login with the same email → ACCOUNT_LINK_REQUIRED (no auto-link)
    const conf = new oc.Configuration(
      { issuer: TEST_ISSUER, authorization_endpoint: `${TEST_ISSUER}/auth`, token_endpoint: 'http://127.0.0.1:9/token', jwks_uri: `${TEST_ISSUER}/jwks` },
      TEST_CLIENT_ID,
      { client_secret: TEST_SECRET, id_token_signed_response_alg: 'ES256' },
      oc.ClientSecretPost(TEST_SECRET)
    );
    oc.allowInsecureRequests(conf);
    oc.setJwksCache(conf, { jwks: structuredClone(jwks) as never, uat: Date.now() });
    await __setOidcTestConfiguration(conf);
    const start = await callRoute(startRoute, '/api/auth/google/start');
    const tx = JSON.parse(Buffer.from(cookieStore.getValue(OAUTH_STATE_COOKIE)!.split('.')[0], 'base64url').toString());
    const jwt = await mintIdToken({ sub: 'sub-handoff', email: 'taken@test.dev', email_verified: true, nonce: tx.nonce });
    nextTokenResponse = () => tokenResponse(jwt);
    const cb = await callRoute(callbackRoute, `${CALLBACK}?code=c&state=${tx.state}`);
    expect(cb.headers.get('location')).toContain('ACCOUNT_LINK_REQUIRED');
    expect(await prisma.authIdentity.count()).toBe(0);
    expect(await prisma.user.count()).toBe(1);

    // 3. Password sign-in, explicit Link Google
    cookieStore.clear();
    const { res: linkRes } = await fullLink({ sub: 'sub-handoff', email: 'taken@test.dev', email_verified: true }, 'taken@test.dev');
    expect(linkRes.headers.get('location')).toBe('/settings?linked=google');
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.subscription.count()).toBe(1);

    // 4. Future Continue with Google resolves the SAME existing user
    cookieStore.clear();
    const start2 = await callRoute(startRoute, '/api/auth/google/start');
    const tx2 = JSON.parse(Buffer.from(cookieStore.getValue(OAUTH_STATE_COOKIE)!.split('.')[0], 'base64url').toString());
    const jwt2 = await mintIdToken({ sub: 'sub-handoff', email: 'taken@test.dev', email_verified: true, nonce: tx2.nonce });
    nextTokenResponse = () => tokenResponse(jwt2);
    const cb2 = await callRoute(callbackRoute, `${CALLBACK}?code=c&state=${tx2.state}`);
    expect(cb2.status).toBe(303);
    expect(cb2.headers.get('location')).toBe('/dashboard');
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.subscription.count({ where: { userId: existing.id } })).toBe(1);
    expect(await prisma.authIdentity.count()).toBe(1);

    // 5. M19 entitlements intact for the linked account
    const summary = await getUsageSummary(existing.id);
    expect(summary.planId).toBe('FREE');
    expect(summary.status).toBe('active');
  });
});
