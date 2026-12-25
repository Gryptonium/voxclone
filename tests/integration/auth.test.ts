import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { POST as registerRoute } from '@/app/api/auth/register/route';
import { POST as loginRoute } from '@/app/api/auth/login/route';
import { POST as logoutRoute } from '@/app/api/auth/logout/route';
import { GET as meRoute } from '@/app/api/auth/me/route';
import { GET as serverStatusRoute } from '@/app/api/server/status/route';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

describe('authentication API', () => {
  it('registers a user, sets session + CSRF cookies', async () => {
    const { res } = await registerUser({ email: 'register@test.dev' });
    expect(res.status).toBe(201);
    expect(cookieStore.getValue('vc_session')).toBeTruthy();
    expect(cookieStore.getValue('vc_csrf')).toBeTruthy();
    const body = await readJson(res);
    expect((body.user as { email: string }).email).toBe('register@test.dev');
  });

  it('rejects duplicate emails with 409', async () => {
    await registerUser({ email: 'dup@test.dev' });
    const res = await callRoute(registerRoute, '/api/auth/register', {
      method: 'POST',
      body: { name: 'Other', email: 'dup@test.dev', password: 'password-1234', terms: true },
    });
    expect(res.status).toBe(409);
  });

  it('returns 400 with validation details for bad input', async () => {
    const res = await callRoute(registerRoute, '/api/auth/register', {
      method: 'POST',
      body: { name: 'A', email: 'not-an-email', password: 'x', terms: true },
    });
    expect(res.status).toBe(400);
    const body = await readJson(res);
    expect((body.error as { code: string }).code).toBe('VALIDATION_ERROR');
  });

  it('rate limits registration per IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const res = await callRoute(registerRoute, '/api/auth/register', {
        method: 'POST',
        body: { name: 'User', email: `rl-reg-${i}@test.dev`, password: 'password-1234', terms: true },
      });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });

  it('logs in, reads /me, and logs out', async () => {
    const { email, password } = await registerUser();
    cookieStore.clear();

    const login = await callRoute(loginRoute, '/api/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    expect(cookieStore.getValue('vc_session')).toBeTruthy();

    const me = await callRoute(meRoute, '/api/auth/me');
    expect(me.status).toBe(200);

    const logout = await callRoute(logoutRoute, '/api/auth/logout', { method: 'POST', headers: csrfHeader() });
    expect(logout.status).toBe(204);
    expect(cookieStore.getValue('vc_session')).toBeFalsy();

    const meAfter = await callRoute(meRoute, '/api/auth/me');
    expect(meAfter.status).toBe(401);
  });

  it('rejects wrong passwords and rate limits login attempts', async () => {
    const { email } = await registerUser();
    const bad = await callRoute(loginRoute, '/api/auth/login', {
      method: 'POST',
      body: { email, password: 'wrong-password' },
    });
    expect(bad.status).toBe(401);

    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await callRoute(loginRoute, '/api/auth/login', {
        method: 'POST',
        body: { email, password: `wrong-${i}` },
      });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });

  it('enforces CSRF on state-changing requests', async () => {
    await registerUser();
    const res = await callRoute(logoutRoute, '/api/auth/logout', { method: 'POST' });
    expect(res.status).toBe(403);
  });

  // Regression: requireAuthedRequest asserted CSRF unconditionally, so
  // authenticated GET routes (server-status page loads) failed with
  // CSRF_FAILED even while signed in. Read-only requests must not require
  // the header — only state-changing ones do.
  it('does not require CSRF on authenticated GET requests', async () => {
    await registerUser({ email: 'csrf-get@test.dev' });
    const res = await callRoute(serverStatusRoute, '/api/server/status');
    expect(res.status).toBe(200);
  });

  it('still enforces CSRF when a GET carries a wrong token', async () => {
    await registerUser({ email: 'csrf-get-bad@test.dev' });
    // A mismatched token must never pass, even on a safe method.
    const res = await callRoute(serverStatusRoute, '/api/server/status', {
      headers: { 'X-CSRF-Token': 'wrong-token' },
    });
    expect(res.status).toBe(403);
  });

  it('returns 401 for /me without a session', async () => {
    const res = await callRoute(meRoute, '/api/auth/me');
    expect(res.status).toBe(401);
  });
});
