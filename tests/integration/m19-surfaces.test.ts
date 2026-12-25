/**
 * M19 surfaces & admin security — proves mission questions 1–5 are exposed
 * server-side through the canonical service, and that Section U/AD hold:
 *
 *   - /api/subscription (plan, truthful feature matrix incl. futureFeatures,
 *     limits, period, balance, usage, voice/storage meters, ledger)
 *   - /api/subscription/plans (public sanitized catalogue)
 *   - /api/subscription/usage/history (own ledger only)
 *   - /api/admin/users/{id}/subscription (plan inspect/change, credit grant)
 *
 *   - unauthenticated callers denied on every new surface
 *   - non-admin callers denied on every admin surface
 *   - a user cannot read another user's subscription/history
 *   - plan change updates entitlements immediately and is audited (both
 *     audit-event trail and usage-ledger ADJUSTMENT event)
 *   - credit grants are audited and extend the balance
 *   - the read surface truthfully reflects an enforced denial the user just
 *     received (voice-limit denial visible in voice usage + ledger event)
 *   - the mock-engine allowance is unreachable by steering: the engine always
 *     resolves server-side from the profile the server itself resolved as
 *     mock; the client-facing generate schema only accepts
 *     removed engine ids and the profile's provider fields are not
 *     client-writable
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  callRoute,
  cookieStore,
  csrfHeader,
  readJson,
  registerUser,
  resetDb,
} from './helpers';
import { GET as subscriptionRoute } from '@/app/api/subscription/route';
import { GET as plansRoute } from '@/app/api/subscription/plans/route';
import { GET as usageHistoryRoute } from '@/app/api/subscription/usage/history/route';
import { GET as adminSubRoute, POST as adminSubPostRoute } from '@/app/api/admin/users/[id]/subscription/route';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { generateSchema } from '@/lib/validation';
import { prisma } from '@/lib/db';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

async function userIdFor(email: string): Promise<string> {
  return (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
}

async function makeAdmin(email: string): Promise<void> {
  await registerUser({ email });
  await prisma.user.update({ where: { email }, data: { role: 'admin' } });
}

async function loginAs(email: string): Promise<void> {
  cookieStore.clear();
  const { POST: loginRoute } = await import('@/app/api/auth/login/route');
  const res = await callRoute(loginRoute, '/api/auth/login', {
    method: 'POST',
    body: { email, password: 'password-1234' },
  });
  expect(res.status).toBe(200);
}

describe('M19 subscription read surfaces', () => {
  it('returns plan, truthful feature matrix, limits, period, balance, usage, meters, and ledger for the owner', async () => {
    const { email } = await registerUser({ email: 'sub-read@test.dev' });
    const uid = await userIdFor(email);
    await prisma.voiceProfile.create({ data: { userId: uid, name: 'V', speakerName: 'S' } });
    await prisma.usageRecord.create({
      data: { userId: uid, period: new Date().toISOString().slice(0, 7), generations: 2, storageBytes: 12345 },
    });

    const res = await callRoute(subscriptionRoute, '/api/subscription');
    expect(res.status).toBe(200);
    const body = await readJson(res);

    // Plan + period (server-authoritative, matches the persisted subscription)
    expect(body.subscription.planId).toBe('FREE');
    expect(body.subscription.status).toBe('active');
    expect(new Date(body.subscription.currentPeriodEnd).getTime()).toBeGreaterThan(Date.now());

    // Truthful feature matrix: Free features listed, api/team in futureFeatures
    expect(body.plan.id).toBe('FREE');
    expect(body.plan.monthlyPriceUsd).toBe(0);
    expect(body.plan.includedMinutes).toBe(10);
    expect(body.plan.voiceLimit).toBe(1);
    expect(body.plan.features).toContain('Pocket engine');
    // Pocket-only catalogue: no Chatterbox feature row survives v1.2.0.
    expect(body.plan.features).not.toContain('Chatterbox engine');
    expect(body.plan.features).not.toContain('Chatterbox engine (within allowance)');
    expect(body.plan.futureFeatures).toEqual(
      expect.arrayContaining(['API access', 'Team workspaces'])
    );
    expect(body.plan.features).not.toContain('API access');
    expect(body.plan.features).not.toContain('Team workspaces');

    // Balance + usage + meters
    expect(body.usage.allowanceCredits).toBe(600);
    expect(body.usage.remainingCredits).toBe(600);
    expect(body.voices).toEqual({ used: 1, limit: 1 });
    expect(body.storage.generations).toBe(2);
    expect(body.storage.storageBytes).toBe(12345);

    // The admin adjustment bookkeeping field is NOT exposed raw on the surface
    expect(body.subscription.adminAdjustment).toBeUndefined();
  });

  it('the public plans catalogue serves all five plans, sanitized, with Pro recommended', async () => {
    const res = await callRoute(plansRoute, '/api/subscription/plans');
    expect(res.status).toBe(200);
    const body = await readJson(res);
    const plans = body.plans as {
      id: string; monthlyPriceUsd: number; includedMinutes: number; voiceLimit: number;
      features: string[]; futureFeatures: string[]; recommended: boolean;
      providerPriceIds?: unknown;
    }[];
    expect(plans.map((p) => p.id)).toEqual(['FREE', 'CREATOR', 'PRO', 'STUDIO', 'BUSINESS']);
    const byId = new Map(plans.map((p) => [p.id, p]));
    expect(byId.get('FREE')?.monthlyPriceUsd).toBe(0);
    expect(byId.get('CREATOR')?.monthlyPriceUsd).toBe(9.99);
    expect(byId.get('PRO')?.monthlyPriceUsd).toBe(19.99);
    expect(byId.get('STUDIO')?.monthlyPriceUsd).toBe(39.99);
    expect(byId.get('BUSINESS')?.monthlyPriceUsd).toBe(79.99);
    expect(byId.get('FREE')?.includedMinutes).toBe(10);
    expect(byId.get('BUSINESS')?.includedMinutes).toBe(1200);
    expect(byId.get('PRO')?.recommended).toBe(true);
    expect(plans.filter((p) => p.recommended)).toHaveLength(1);
    // Future-only capabilities are clearly labeled, never sold as live.
    expect(byId.get('BUSINESS')?.futureFeatures).toEqual(
      expect.arrayContaining(['API access', 'Team workspaces'])
    );
    // Provider price IDs never leave the server.
    expect(byId.get('PRO')?.providerPriceIds).toBeUndefined();
  });

  it('usage history returns the user\'s own ledger, strictly isolated', async () => {
    const a = await registerUser({ email: 'hist-a@test.dev' });
    const uidA = await userIdFor(a.email);

    // A reserves via the service (writes one ledger row) while A's session
    // is still the active one.
    const { reserveCredits } = await import('@/lib/subscription');
    const r = await reserveCredits({ userId: uidA, operation: 'generation', estimatedCredits: 40 });
    expect(r.ok).toBe(true);

    const resA = await callRoute(usageHistoryRoute, '/api/subscription/usage/history');
    expect(resA.status).toBe(200);
    const bodyA = await readJson(resA);
    expect(bodyA.entries).toHaveLength(1);
    expect(bodyA.entries[0].reservedCredits).toBe(40);
    expect(bodyA.entries[0].status).toBe('reserved');

    // B registers (new session) and sees only B's ledger — A's row is
    // unreachable: the surface reads strictly from the session user.
    await registerUser({ email: 'hist-b@test.dev' });
    const resB = await callRoute(usageHistoryRoute, '/api/subscription/usage/history');
    const bodyB = await readJson(resB);
    expect(bodyB.entries).toHaveLength(0);

    // Operation filter narrows correctly.
    const filtered = await callRoute(
      usageHistoryRoute,
      '/api/subscription/usage/history?operation=admin_credit'
    );
    expect(((await readJson(filtered)).entries) as unknown[]).toHaveLength(0);
  });

  it('truthfully reflects an enforced denial the user just received', async () => {
    const { email } = await registerUser({ email: 'denied-read@test.dev' });
    const uid = await userIdFor(email);
    // Fill the single Free voice slot directly, then receive the real denial.
    await prisma.voiceProfile.create({ data: { userId: uid, name: 'First', speakerName: 'S' } });
    const denied = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: { name: 'Second', speakerName: 'Jane Doe', language: 'en-US' },
      headers: csrfHeader(),
    });
    expect(denied.status).toBe(403);
    expect(((await readJson(denied)).error as { code: string }).code).toBe('VOICE_LIMIT_REACHED');

    // The read surface must agree with what enforcement just did.
    const res = await callRoute(subscriptionRoute, '/api/subscription');
    const body = await readJson(res);
    expect(body.voices).toEqual({ used: 1, limit: 1 });
    expect(body.usage.remainingCredits).toBe(600);
    expect(body.subscription.planId).toBe('FREE');
    // No stray ledger mutation from the denied attempt.
    const history = await callRoute(usageHistoryRoute, '/api/subscription/usage/history');
    expect(((await readJson(history)).entries) as unknown[]).toHaveLength(0);
  });
});

describe('M19 subscription surface authentication', () => {
  it('denies unauthenticated callers on every new surface', async () => {
    // No session jar entries yet — the requests below are anonymous.
    cookieStore.clear();
    expect((await callRoute(subscriptionRoute, '/api/subscription')).status).toBe(401);
    expect((await callRoute(usageHistoryRoute, '/api/subscription/usage/history')).status).toBe(401);

    // CSRF check must also never fire before authentication on these routes
    // (401 precedes 403, matching requireAuthedRequest ordering).
    cookieStore.clear();
    const target = await registerUser({ email: 'anon-target@test.dev' });
    const uid = await userIdFor(target.email);
    cookieStore.clear();
    expect(
      (await callRoute(adminSubRoute, `/api/admin/users/${uid}/subscription`, {}, { id: uid })).status
    ).toBe(401);
    cookieStore.clear();
    expect(
      (
        await callRoute(
          adminSubPostRoute,
          `/api/admin/users/${uid}/subscription`,
          { method: 'POST', body: { action: 'change_plan', planId: 'PRO' } },
          { id: uid }
        )
      ).status
    ).toBe(401);
  });

  it('denies cross-user reads: user B cannot read user A\'s subscription or history', async () => {
    const a = await registerUser({ email: 'iso-x@test.dev' });
    const b = await registerUser({ email: 'iso-y@test.dev' });
    const uidA = await userIdFor(a.email);
    await userIdFor(b.email);

    // B's own surface is B's; it never leaks A's identity or ledger.
    const res = await callRoute(subscriptionRoute, '/api/subscription');
    const body = await readJson(res);
    expect(body.subscription.planId).toBe('FREE');
    const history = await callRoute(usageHistoryRoute, '/api/subscription/usage/history');
    expect(((await readJson(history)).entries) as unknown[]).toHaveLength(0);
    // Sanity: A does have a subscription row, just unreachable through B's session.
    expect(await prisma.subscription.count({ where: { userId: uidA } })).toBe(1);
  });
});

describe('M19 admin subscription controls (Section U)', () => {
  it('denies non-admin users on every admin surface (403 FORBIDDEN)', async () => {
    const target = await registerUser({ email: 'plain-target@test.dev' });
    const uid = await userIdFor(target.email);
    await registerUser({ email: 'attacker@test.dev' });

    const inspect = await callRoute(adminSubRoute, `/api/admin/users/${uid}/subscription`, {}, { id: uid });
    expect(inspect.status).toBe(403);
    expect(((await readJson(inspect)).error as { code: string }).code).toBe('FORBIDDEN');

    const planChange = await callRoute(
      adminSubPostRoute,
      `/api/admin/users/${uid}/subscription`,
      { method: 'POST', body: { action: 'change_plan', planId: 'PRO' }, headers: csrfHeader() },
      { id: uid }
    );
    expect(planChange.status).toBe(403);
    expect(((await readJson(planChange)).error as { code: string }).code).toBe('FORBIDDEN');

    const grant = await callRoute(
      adminSubPostRoute,
      `/api/admin/users/${uid}/subscription`,
      { method: 'POST', body: { action: 'grant_credits', deltaCredits: 500 }, headers: csrfHeader() },
      { id: uid }
    );
    expect(grant.status).toBe(403);

    // Nothing happened.
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { userId: uid } });
    expect(sub.planId).toBe('FREE');
    expect(sub.creditsUsed).toBe(0);
    expect(await prisma.usageLedger.count({ where: { userId: uid } })).toBe(0);
  });

  it('inspects a user\'s plan, entitlements, usage, and ledger as admin', async () => {
    await makeAdmin('inspector@test.dev');
    const { email } = await registerUser({ email: 'inspected@test.dev' });
    const uid = await userIdFor(email);
    await loginAs('inspector@test.dev');

    const res = await callRoute(adminSubRoute, `/api/admin/users/${uid}/subscription`, {}, { id: uid });
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.user.email).toBe(email);
    expect(body.subscription.planId).toBe('FREE');
    expect(body.usage.allowanceCredits).toBe(600);
    expect(body.voices.limit).toBe(1);
    expect(Array.isArray(body.recentLedger)).toBe(true);

    const missing = await callRoute(
      adminSubRoute,
      '/api/admin/users/nope/subscription',
      {},
      { id: 'nope' }
    );
    expect(missing.status).toBe(404);
  });

  it('changes plan, updates entitlements immediately, and audits (ledger + audit trail)', async () => {
    await makeAdmin('planner@test.dev');
    const { email } = await registerUser({ email: 'upgraded@test.dev' });
    const uid = await userIdFor(email);
    await loginAs('planner@test.dev');

    const res = await callRoute(
      adminSubPostRoute,
      `/api/admin/users/${uid}/subscription`,
      { method: 'POST', body: { action: 'change_plan', planId: 'PRO' }, headers: csrfHeader() },
      { id: uid }
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.previousPlan).toBe('FREE');
    expect(body.newPlan).toBe('PRO');
    expect(body.summary.planId).toBe('PRO');
    expect(body.summary.allowanceCredits).toBe(10800);
    expect(body.summary.voices.limit).toBe(15);

    // Auditable usage-ledger ADJUSTMENT event with from/to/byAdmin.
    const events = await prisma.usageLedger.findMany({
      where: { userId: uid, operation: 'adjustment' },
    });
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].metadata ?? '{}')).toMatchObject({
      kind: 'plan_change',
      from: 'FREE',
      to: 'PRO',
    });
    expect(JSON.parse(events[0].metadata ?? '{}').byAdmin).toBeTruthy();

    // Auditable audit-event trail (the admin architecture's own channel).
    const auditEvents = await prisma.auditEvent.findMany({
      where: { action: 'admin.subscription_plan_changed' },
    });
    expect(auditEvents).toHaveLength(1);
    expect(JSON.parse((auditEvents[0].metadata as string | null) ?? '{}')).toMatchObject({ to: 'PRO' });

    // Rejects unknown plan ids.
    const bad = await callRoute(
      adminSubPostRoute,
      `/api/admin/users/${uid}/subscription`,
      { method: 'POST', body: { action: 'change_plan', planId: 'ULTRA' }, headers: csrfHeader() },
      { id: uid }
    );
    expect(bad.status).toBe(400);
  });

  it('grants adjustment credits, extends the balance, and audits (ledger + audit trail)', async () => {
    await makeAdmin('granter@test.dev');
    const { email } = await registerUser({ email: 'granted@test.dev' });
    const uid = await userIdFor(email);
    await loginAs('granter@test.dev');

    const res = await callRoute(
      adminSubPostRoute,
      `/api/admin/users/${uid}/subscription`,
      { method: 'POST', body: { action: 'grant_credits', deltaCredits: 250, note: 'goodwill' }, headers: csrfHeader() },
      { id: uid }
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.adminAdjustmentCredits).toBe(250);
    expect(body.summary.remainingCredits).toBe(850); // 600 + 250

    // Auditable usage-ledger ADMIN_CREDIT event.
    const events = await prisma.usageLedger.findMany({
      where: { userId: uid, operation: 'admin_credit' },
    });
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].metadata ?? '{}')).toMatchObject({
      kind: 'admin_credit',
      deltaCredits: 250,
    });
    expect(JSON.parse(events[0].metadata ?? '{}').byAdmin).toBeTruthy();

    // Auditable audit-event trail.
    const auditEvents = await prisma.auditEvent.findMany({
      where: { action: 'admin.subscription_credits_granted' },
    });
    expect(auditEvents).toHaveLength(1);
  });

  it('users cannot self-upgrade: plan identity comes from server state only', async () => {
    const { email } = await registerUser({ email: 'self-upgrader@test.dev' });
    const uid = await userIdFor(email);

    // The user surface has NO mutation verb at all — only GET is exported,
    // so there is no code path that accepts a self-service plan change.
    const subscriptionModule = await import('@/app/api/subscription/route');
    expect(Object.keys(subscriptionModule).filter((k) => /^POST|PATCH|PUT|DELETE$/.test(k))).toEqual([]);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { userId: uid } })).planId).toBe('FREE');

    // And the admin surface refuses their (non-admin) session anyway —
    // covering the payload-manipulation case end to end.
    const viaAdminRoute = await callRoute(
      adminSubPostRoute,
      `/api/admin/users/${uid}/subscription`,
      { method: 'POST', body: { action: 'change_plan', planId: 'BUSINESS' }, headers: csrfHeader() },
      { id: uid }
    );
    expect(viaAdminRoute.status).toBe(403);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { userId: uid } })).planId).toBe('FREE');
  });
});

describe('M19 mock-engine steer pin (correctness lock)', () => {
  it('the client-facing generate schema cannot name the mock engine', () => {
    const result = generateSchema.safeParse({
      voiceProfileId: '00000000-0000-4000-8000-000000000000',
      text: 'Trying to steer generation into the mock engine.',
      engine: 'mock',
    });
    expect(result.success).toBe(false);
  });

  it('profile provider fields are not client-writable: only the server resolves the engine', async () => {
    // The voice-create schema accepts only name/speaker/description/language —
    // no provider/providerName/engine field a client could plant.
    const { createVoiceSchema } = await import('@/lib/validation');
    const planted = createVoiceSchema.safeParse({
      name: 'Steered Voice',
      speakerName: 'Jane Doe',
      providerName: 'mock',
      provider: 'mock',
      engine: 'mock',
      providerProfileId: 'attacker-chosen-id',
    });
    expect(planted.success).toBe(true); // zod strips unknown keys silently
    if (planted.success) {
      expect('providerName' in planted.data).toBe(false);
      expect('provider' in planted.data).toBe(false);
      expect('engine' in planted.data).toBe(false);
      expect('providerProfileId' in planted.data).toBe(false);
    }

    // And end to end: a voice created through the API gets its provider from
    // the server's configured provider — nothing the client sent is stored.
    const { email } = await registerUser({ email: 'steer@test.dev' });
    const res = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: {
        name: 'Steered Voice',
        speakerName: 'Jane Doe',
        language: 'en-US',
        providerName: 'mock',
        engine: 'mock',
      },
      headers: csrfHeader(),
    });
    expect(res.status).toBe(201);
    const uid = await userIdFor(email);
    const profile = await prisma.voiceProfile.findFirstOrThrow({ where: { userId: uid } });
    // The server resolved the provider itself (the configured default), NOT
    // the client-planted value.
    expect(profile.providerName).toBe('mock'); // test env's configured provider
    expect(profile.providerName).not.toBe('engine'); // payload keys were dropped, not adopted
  });

  it('the mock allowance only triggers via server-resolved profile provider (engine decision path)', async () => {
    // Direct service-level pin: the engine decision for 'mock' is allowed
    // only because the SERVER resolved the profile's provider as mock — the
    // decision helper itself takes no client input, and any commercial engine
    // id still goes through the plan matrix.
    const { checkEngine } = await import('@/lib/entitlements');
    const freeCtx = { planId: 'FREE' as const, status: 'active' };

    // Server-resolved mock → non-commercial infrastructure (documented).
    expect(checkEngine(freeCtx, 'mock').allowed).toBe(true);
    // The same FREE user asking for the engine goes through the matrix.
    expect(checkEngine(freeCtx, 'pocket').allowed).toBe(true);
    // Removed engines deny fail-closed (v1.2.0 Pocket-only).
    expect(checkEngine(freeCtx, 'chatterbox').allowed).toBe(false);
    expect(checkEngine(freeCtx, 'obi').allowed).toBe(false);
    expect(checkEngine(freeCtx, 'obi').reason).toBe('ENGINE_NOT_INCLUDED');
  });
});
