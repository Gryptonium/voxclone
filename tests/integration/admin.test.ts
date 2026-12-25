import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { GET as listUsersRoute } from '@/app/api/admin/users/route';
import { PATCH as patchUserRoute } from '@/app/api/admin/users/[id]/route';
import { POST as revokeRoute } from '@/app/api/admin/users/[id]/revoke/route';
import { POST as adminSubPostRoute } from '@/app/api/admin/users/[id]/subscription/route';
import { POST as loginRoute } from '@/app/api/auth/login/route';
import { prisma } from '@/lib/db';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

async function makeAdmin(email: string): Promise<void> {
  await registerUser({ email });
  await prisma.user.update({ where: { email }, data: { role: 'admin' } });
}

/** Clear the jar and sign in as the given user (registerUser's default password). */
async function loginAs(email: string): Promise<void> {
  cookieStore.clear();
  const res = await callRoute(loginRoute, '/api/auth/login', {
    method: 'POST',
    body: { email, password: 'password-1234' },
  });
  expect(res.status).toBe(200);
}

describe('admin API', () => {
  it('requires the admin role (401 anonymous, 403 regular user)', async () => {
    const anon = await callRoute(listUsersRoute, '/api/admin/users');
    expect(anon.status).toBe(401);

    await registerUser({ email: 'plain@test.dev' });
    const res = await callRoute(listUsersRoute, '/api/admin/users');
    expect(res.status).toBe(403);
    const body = await readJson(res);
    expect((body.error as { code: string }).code).toBe('FORBIDDEN');
  });

  it('lists users with roles and usage', async () => {
    await makeAdmin('admin@test.dev');
    await registerUser({ email: 'u1@test.dev' });
    await loginAs('admin@test.dev');

    const res = await callRoute(listUsersRoute, '/api/admin/users');
    expect(res.status).toBe(200);
    const body = await readJson(res);
    const users = body.users as { email: string; role: string; profileCount: number }[];
    const byEmail = new Map(users.map((u) => [u.email, u]));
    expect(byEmail.has('admin@test.dev')).toBe(true);
    expect(byEmail.get('u1@test.dev')?.role).toBe('user');
    expect(users.every((u) => typeof u.profileCount === 'number')).toBe(true);
  });

  it('lists per-user subscription summaries that track audited plan/credit changes', async () => {
    await makeAdmin('admin@test.dev');
    await registerUser({ email: 'plan-target@test.dev' });
    const target = await prisma.user.findUniqueOrThrow({ where: { email: 'plan-target@test.dev' } });
    await loginAs('admin@test.dev');

    const list = async () => {
      const res = await callRoute(listUsersRoute, '/api/admin/users');
      expect(res.status).toBe(200);
      const body = await readJson(res);
      const users = body.users as {
        id: string;
        subscription: {
          planId: string;
          status: string;
          currentPeriodEnd: string;
          remainingCredits: number;
          usedCredits: number;
          allowanceCredits: number;
        } | null;
      }[];
      return users.find((u) => u.id === target.id)!.subscription;
    };

    // Baseline: the M19 bootstrap creates an active FREE subscription with
    // the plan's base allowance untouched.
    const base = await list();
    expect(base).not.toBeNull();
    expect(base!.planId).toBe('FREE');
    expect(base!.status).toBe('active');
    expect(base!.usedCredits).toBe(0);
    expect(base!.remainingCredits).toBe(base!.allowanceCredits);
    const freeAllowance = base!.allowanceCredits;

    // change_plan through the audited API — reflected in the very next list read.
    const change = await callRoute(
      adminSubPostRoute,
      `/api/admin/users/${target.id}/subscription`,
      { method: 'POST', body: { action: 'change_plan', planId: 'PRO' }, headers: csrfHeader() },
      { id: target.id }
    );
    expect(change.status).toBe(200);

    const pro = await list();
    expect(pro!.planId).toBe('PRO');
    expect(pro!.status).toBe('active');
    expect(pro!.allowanceCredits).toBeGreaterThan(freeAllowance);
    expect(pro!.remainingCredits).toBe(pro!.allowanceCredits);

    // grant_credits adds an admin adjustment on top of the plan allowance.
    const grant = await callRoute(
      adminSubPostRoute,
      `/api/admin/users/${target.id}/subscription`,
      { method: 'POST', body: { action: 'grant_credits', deltaCredits: 120, note: 'goodwill' }, headers: csrfHeader() },
      { id: target.id }
    );
    expect(grant.status).toBe(200);

    const after = await list();
    expect(after!.remainingCredits).toBe(pro!.allowanceCredits + 120);
    expect(after!.allowanceCredits).toBe(pro!.allowanceCredits + 120);
  });

  it('promotes and demotes a user', async () => {
    await makeAdmin('admin@test.dev');
    await registerUser({ email: 'target@test.dev' });
    const target = await prisma.user.findUniqueOrThrow({ where: { email: 'target@test.dev' } });
    await loginAs('admin@test.dev');

    const promote = await callRoute(
      patchUserRoute,
      `/api/admin/users/${target.id}`,
      { method: 'PATCH', body: { role: 'admin' }, headers: csrfHeader() },
      { id: target.id }
    );
    expect(promote.status).toBe(200);

    const demote = await callRoute(
      patchUserRoute,
      `/api/admin/users/${target.id}`,
      { method: 'PATCH', body: { role: 'user' }, headers: csrfHeader() },
      { id: target.id }
    );
    expect(demote.status).toBe(200);

    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(fresh.role).toBe('user');
  });

  it('rejects invalid roles and self-modification', async () => {
    await makeAdmin('admin@test.dev');
    const admin = await prisma.user.findUniqueOrThrow({ where: { email: 'admin@test.dev' } });

    const invalid = await callRoute(
      patchUserRoute,
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: { role: 'superuser' }, headers: csrfHeader() },
      { id: admin.id }
    );
    expect(invalid.status).toBe(400);

    const self = await callRoute(
      patchUserRoute,
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: { role: 'user' }, headers: csrfHeader() },
      { id: admin.id }
    );
    expect(self.status).toBe(400);
    const body = await readJson(self);
    expect((body.error as { code: string }).code).toBe('CANNOT_MODIFY_SELF');
  });

  it('revokes an account and blocks its sign-in', async () => {
    await makeAdmin('admin@test.dev');
    const { email, password } = await registerUser({ email: 'abuser@test.dev' });
    const abuser = await prisma.user.findUniqueOrThrow({ where: { email } });
    await loginAs('admin@test.dev');

    const revoke = await callRoute(
      revokeRoute,
      `/api/admin/users/${abuser.id}/revoke`,
      { method: 'POST', headers: csrfHeader() },
      { id: abuser.id }
    );
    expect(revoke.status).toBe(204);

    // The revoked user can no longer sign in.
    cookieStore.clear();
    const login = await callRoute(loginRoute, '/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    expect(login.status).toBe(401);

    // Revoking the same account again is rejected.
    await loginAs('admin@test.dev');
    const again = await callRoute(
      revokeRoute,
      `/api/admin/users/${abuser.id}/revoke`,
      { method: 'POST', headers: csrfHeader() },
      { id: abuser.id }
    );
    expect(again.status).toBe(409);
  });
});
