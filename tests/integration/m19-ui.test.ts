/**
 * M19 UI pass — route-level proof that the UI layer renders server truth:
 *
 *   1. the pricing page's data source (GET /api/subscription/plans) serves the
 *      exact Section A display values for all five plans — the same catalogue
 *      the pricing page renders and enforcement uses;
 *   2. after a REAL enforced voice-limit denial (POST /api/voices → 403
 *      VOICE_LIMIT_REACHED), GET /api/subscription mirrors it exactly —
 *      voices.used = voices.limit — which is what the Dashboard/Settings
 *      meters render, with no stray ledger mutation;
 *   3. an enforced INSUFFICIENT_CREDITS denial from the real generation path
 *      carries the structured details the DenialCard renders (balance with
 *      remaining allowance, View Plans action) through the same
 *      asDenial → denialView pipeline the components use.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { GET as plansRoute } from '@/app/api/subscription/plans/route';
import { GET as subscriptionRoute } from '@/app/api/subscription/route';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';
import { POST as consentRoute } from '@/app/api/voices/[id]/consent/route';
import { POST as generateRoute } from '@/app/api/voices/[id]/generate/route';
import { prisma } from '@/lib/db';
import { synthesizeSpeech } from '@/lib/audio';
import { asDenial, denialView, pricingTierView, type PricingTierView } from '@/lib/display';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

function wavForm(text: string): FormData {
  const form = new FormData();
  form.append('file', new Blob([synthesizeSpeech({ text, includeDisclosure: false }).buffer], { type: 'audio/wav' }), 'sample.wav');
  return form;
}

async function buildReadyVoice(email: string): Promise<string> {
  await registerUser({ email });
  const create = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name: 'Ready Voice', speakerName: 'Jane Doe', language: 'en-US' },
    headers: csrfHeader(),
  });
  const voiceId = ((await readJson(create)).profile as { id: string }).id;

  const up = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, {
    method: 'POST',
    form: wavForm('A sufficiently long sample sentence for the UI display tests.'),
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(up.status).toBe(201);

  const consent = await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
    method: 'POST',
    body: { speakerName: 'Jane Doe', authorizationType: 'SELF', declaration: 'I am the speaker and I authorize this voice.', agreed: true },
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(consent.status).toBe(201);
  return voiceId;
}

describe('pricing page data source serves catalogue truth (Section Y)', () => {
  it('renders exact Section A display values for all five plans', async () => {
    const res = await callRoute(plansRoute, '/api/subscription/plans');
    expect(res.status).toBe(200);
    const body = await readJson(res);
    const tiers: PricingTierView[] = body.plans.map(pricingTierView);

    expect(tiers.map((t) => t.name)).toEqual(['Free', 'Creator', 'Pro', 'Studio', 'Business']);
    expect(tiers.map((t) => t.price)).toEqual(['Free', '$9.99', '$19.99', '$39.99', '$79.99']);
    expect(tiers.map((t) => t.minutes)).toEqual([10, 60, 180, 500, 1200]);
    expect(tiers.map((t) => t.voices)).toEqual([1, 5, 15, 50, 100]);
    expect(tiers.filter((t) => t.recommended).map((t) => t.id)).toEqual(['PRO']);
    // Future capabilities stay off the feature list everywhere.
    for (const t of tiers) {
      expect(t.features).not.toContain('API access');
      expect(t.features).not.toContain('Team workspaces');
    }
  });
});

describe('account surface reflects a real enforced denial (Section X)', () => {
  it('after a voice-limit 403 the meters show used = limit, with no ledger mutation', async () => {
    const { email } = await registerUser({ email: 'ui-voice-limit@test.dev' });
    const uid = (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
    // FREE allows 1 voice; it is already used.
    await prisma.voiceProfile.create({ data: { userId: uid, name: 'Existing', speakerName: 'Jane Doe' } });

    const denied = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: { name: 'Second voice', speakerName: 'Jane Doe', language: 'en-US' },
      headers: csrfHeader(),
    });
    expect(denied.status).toBe(403);
    expect((await readJson(denied)).error.code).toBe('VOICE_LIMIT_REACHED');

    // The account/dashboard surfaces read this — it must mirror the denial.
    const res = await callRoute(subscriptionRoute, '/api/subscription');
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.voices).toEqual({ used: 1, limit: 1 });
    expect(body.subscription.planId).toBe('FREE');
    // A denied creation consumes nothing and books no accounting event.
    expect(body.ledger).toEqual([]);
  });
});

describe('denial rendering receives the structured details the server sends (Section Z)', () => {
  it('an enforced INSUFFICIENT_CREDITS denial carries balance + View Plans context for DenialCard', async () => {
    const voiceId = await buildReadyVoice('ui-insufficient@test.dev');
    const uid = (await prisma.user.findUniqueOrThrow({ where: { email: 'ui-insufficient@test.dev' } })).id;
    // Exhaust the FREE allowance directly (deterministic — same fixture style
    // as the enforcement suite).
    await prisma.subscription.update({ where: { userId: uid }, data: { creditsUsed: 600 } });

    const gen = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
      method: 'POST',
      body: {
        voiceProfileId: voiceId,
        text: 'This generation must be denied because no credits remain.',
        language: 'en-US',
        speed: 1,
        stability: 0.5,
        outputFormat: 'wav',
        mode: 'final',
        engine: 'pocket',
      },
      headers: csrfHeader(),
    }, { id: voiceId });
    expect(gen.status).toBe(402);

    const body = await readJson(gen);
    const error = body.error as { code: string; message: string; details?: Record<string, unknown> };
    expect(error.code).toBe('INSUFFICIENT_CREDITS');

    // The exact transformation DenialCard performs on the caught ApiClientError.
    const denial = asDenial({
      name: 'ApiClientError',
      code: error.code,
      message: error.message,
      details: error.details,
    });
    expect(denial).not.toBeNull();
    const view = denialView(denial!);
    // Balance copy derives from the SERVER's structured details, not client math.
    expect(view.lines.join(' ')).toContain('0 of 10 min');
    expect(view.lines.join(' ')).toContain('0 min remaining');
    expect(view.action).toEqual({ label: 'View plans', href: '/pricing' });
  });
});
