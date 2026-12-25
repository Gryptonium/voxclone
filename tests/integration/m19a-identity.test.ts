/**
 * M19A-P2 — password regression with nullable `User.passwordHash`.
 *
 * An account without a password (future Google-only users) must fail
 * credential login through the SAME generic 401 INVALID_CREDENTIALS path as
 * a wrong password: bcrypt never receives null, and the response never
 * reveals which authentication methods an account has.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, readJson, registerUser, resetDb } from './helpers';
import { POST as loginRoute } from '@/app/api/auth/login/route';
import { prisma } from '@/lib/db';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

const loginAs = (email: string, password = 'password-1234') =>
  callRoute(loginRoute, '/api/auth/login', { method: 'POST', body: { email, password } });

const errorCode = async (res: Response) => ((await readJson(res)).error as { code: string }).code;
const errorBody = async (res: Response) => (await readJson(res)).error as { code: string; message: string };

describe('M19A password login with nullable passwordHash', () => {
  it('existing password login still succeeds', async () => {
    const { res } = await registerUser({ email: 'pw@test.dev' });
    expect(res.status).toBe(201);
    const login = await loginAs('pw@test.dev');
    expect(login.status).toBe(200);
  });

  it('null passwordHash fails with the same generic 401 as a wrong password', async () => {
    await registerUser({ email: 'nulled@test.dev' });
    await prisma.user.update({ where: { email: 'nulled@test.dev' }, data: { passwordHash: null } });

    const nullLogin = await loginAs('nulled@test.dev');
    expect(nullLogin.status).toBe(401);
    const nullBody = await errorBody(nullLogin);
    expect(nullBody.code).toBe('INVALID_CREDENTIALS');

    const wrongLogin = await loginAs('nulled@test.dev', 'definitely-wrong-pw');
    expect(wrongLogin.status).toBe(nullLogin.status);
    const wrongBody = await errorBody(wrongLogin);
    expect(wrongBody.code).toBe(nullBody.code);
    expect(wrongBody.message).toBe(nullBody.message);
  });

  it('null-password and unknown-email logins are indistinguishable (no method enumeration)', async () => {
    await registerUser({ email: 'leak@test.dev' });
    await prisma.user.update({ where: { email: 'leak@test.dev' }, data: { passwordHash: null } });

    const nullLogin = await loginAs('leak@test.dev', 'whatever-password');
    const unknownLogin = await loginAs('ghost@test.dev', 'whatever-password');
    expect(nullLogin.status).toBe(unknownLogin.status);
    const a = await errorBody(nullLogin);
    const b = await errorBody(unknownLogin);
    expect(a.code).toBe(b.code);
    expect(a.message).toBe(b.message);
  });

  it('revoked password user remains denied with the generic error', async () => {
    await registerUser({ email: 'revoked@test.dev' });
    await prisma.user.update({ where: { email: 'revoked@test.dev' }, data: { deletedAt: new Date() } });
    const login = await loginAs('revoked@test.dev');
    expect(login.status).toBe(401);
    expect(await errorCode(login)).toBe('INVALID_CREDENTIALS');
  });

  it('wrong password on a normal account remains a generic failure', async () => {
    await registerUser({ email: 'wrongpw@test.dev' });
    const login = await loginAs('wrongpw@test.dev', 'not-the-password');
    expect(login.status).toBe(401);
    expect(await errorCode(login)).toBe('INVALID_CREDENTIALS');
  });
});
