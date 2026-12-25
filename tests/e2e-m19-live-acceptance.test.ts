/**
 * M19 LIVE ACCEPTANCE EVIDENCE (mission Sections AG/AH) — runs against the
 * real local Pocket TTS server (:8010).
 *
 * v1.2.0 Pocket-only consolidation: Chatterbox and OBI are removed from the
 * application and are deliberately NOT running for this suite. Each gate
 * produces auditable evidence against the sole engine; the usage-ledger rows
 * written by the enforced generation paths are dumped (human-readable) to
 * tmp/m19-live-evidence.md AND asserted for the exact accounting semantics:
 *
 *   A  Pocket real generation      → reserve → settle actuals × multiplier
 *   B  Studio AND Director finals  → both routes settle on Pocket × 1.0
 *                                    (replaces the removed Chatterbox gate)
 *   C  Failure / release           → Pocket stopped, reservation RELEASED,
 *                                    balance restored, no removed-engine
 *                                    fallback, restart → recovery
 *   D  Cache hit settles ZERO      → Director cached sibling adds no charge
 *   E  Director per-segment        → only newly synthesized segments charged;
 *                                    control change re-charges exactly one
 *                                    segment; forced retry charges once
 *   F  Preview                     → operation PREVIEW on Pocket at 0.2×,
 *                                    final stays GENERATION on Pocket 1×
 *   G  Free plan                   → provisioning, voice limit, removed-engine
 *                                    rejection, permitted generation
 *   H  Plan change                 → admin FREE→PRO→FREE honored immediately
 *                                    by enforcement, fully audited, no data loss
 *
 * Like tests/e2e-multi-engine.test.ts, this file opts INTO the live engine
 * with vi.hoisted before setup-env flips it to a dead port, and skips
 * meaningfully when the engine is down (except the failure gate, which
 * requires Pocket to be up so it can stop it).
 *
 * EVIDENCE-ONLY: this suite changes no production behavior. The single
 * production-side interaction is stopping/starting the locally-running Pocket
 * server (started by the operator for acceptance), which it restores in a
 * finally block.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, execSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './integration/helpers';
import { POST as createVoiceRoute } from '@/app/api/voices/route';
import { POST as uploadSampleRoute } from '@/app/api/voices/[id]/samples/route';
import { POST as consentRoute } from '@/app/api/voices/[id]/consent/route';
import { POST as generateRoute } from '@/app/api/voices/[id]/generate/route';
import { GET as getGenerationRoute } from '@/app/api/generations/[id]/route';
import { GET as generationAudioRoute } from '@/app/api/generations/[id]/audio/route';
import { GET as storageRoute } from '@/app/api/storage/route';
import { GET as enginesRoute } from '@/app/api/provider/engines/route';
import { GET as subscriptionRoute } from '@/app/api/subscription/route';
import { POST as segmentRoute } from '@/app/api/director/generate-segment/route';
import { POST as adminSubRoute } from '@/app/api/admin/users/[id]/subscription/route';
import { synthesizeSpeech, parseWavInfo } from '@/lib/audio';
import { prisma } from '@/lib/db';

const liveUrls = vi.hoisted(() => {
  process.env.POCKET_BASE_URL = 'http://127.0.0.1:8010';
});
void liveUrls;

// ---------------------------------------------------------------- evidence log
const EVIDENCE_PATH = join(process.cwd(), 'tmp', 'm19-live-evidence.md');
function evidence(gate: string, title: string, data?: unknown): void {
  const line = data === undefined
    ? `\n## ${gate} — ${title}\n`
    : `\n## ${gate} — ${title}\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\`\n`;
  try {
    mkdirSync(join(process.cwd(), 'tmp'), { recursive: true });
    appendFileSync(EVIDENCE_PATH, line);
  } catch {
    // evidence file is best-effort; assertions below are the real gate
  }
  console.log(`[evidence:${gate}] ${title}${data !== undefined ? ` ${JSON.stringify(data).slice(0, 400)}` : ''}`);
}

// ---------------------------------------------------------------- engine probes
async function engineUp(base: string): Promise<boolean> {
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}
const pocketUp = await engineUp('http://127.0.0.1:8010');

// ---------------------------------------------------------------- helpers
const FINAL_TEXT = 'Artificial intelligence is changing the way cybersecurity professionals analyze and respond to threats.';

function wavForm(text: string): FormData {
  const form = new FormData();
  form.append('file', new Blob([synthesizeSpeech({ text, includeDisclosure: false }).buffer], { type: 'audio/wav' }), 'sample.wav');
  return form;
}

const LONG_SAMPLE_TEXT =
  'Welcome to this comprehensive training session on modern cybersecurity practices. ' +
  'Over the next several minutes we will explore the fundamental principles that guide ' +
  'defensive security operations, and how professionals build resilient systems.';

async function buildReadyVoice(email: string): Promise<string> {
  await registerUser({ email });
  const create = await callRoute(createVoiceRoute, '/api/voices', {
    method: 'POST',
    body: { name: 'Acceptance Voice', speakerName: 'Acceptance Speaker', language: 'en-US' },
    headers: csrfHeader(),
  });
  const voiceId = ((await readJson(create)).profile as { id: string }).id;

  const up = await callRoute(uploadSampleRoute, `/api/voices/${voiceId}/samples`, {
    method: 'POST',
    form: wavForm(LONG_SAMPLE_TEXT),
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(up.status).toBe(201);

  const consent = await callRoute(consentRoute, `/api/voices/${voiceId}/consent`, {
    method: 'POST',
    body: { speakerName: 'Acceptance Speaker', authorizationType: 'SELF', declaration: 'I am the speaker and I authorize this voice.', agreed: true },
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(consent.status).toBe(201);
  await prisma.voiceProfile.update({ where: { id: voiceId }, data: { status: 'ready' } });
  return voiceId;
}

async function userIdFor(email: string): Promise<string> {
  return (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
}

async function balanceOf(userId: string): Promise<number> {
  return (await prisma.subscription.findUniqueOrThrow({ where: { userId } })).creditsUsed;
}

/** Dump the user's usage ledger as evidence and return it. */
async function ledgerDump(gate: string, userId: string) {
  const rows = await prisma.usageLedger.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  evidence(gate, 'usage ledger rows', rows);
  return rows;
}

async function generateAndSettle(
  voiceId: string,
  engine: 'pocket' | undefined = 'pocket',
  mode: 'preview' | 'final' = 'final',
  timeoutMs = 300_000,
) {
  const submit = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
    method: 'POST',
    body: {
      voiceProfileId: voiceId,
      text: FINAL_TEXT,
      language: 'en-US',
      speed: 1,
      stability: 0.5,
      outputFormat: 'wav',
      mode,
      ...(engine ? { engine } : {}),
      quality: 'fast',
    },
    headers: csrfHeader(),
  }, { id: voiceId });
  expect(submit.status).toBe(202);
  const { generation } = await readJson(submit) as { generation: { id: string; kind?: string; providerName?: string } };

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await callRoute(getGenerationRoute, `/api/generations/${generation.id}`, {}, { id: generation.id });
    const body = await readJson(res) as { generation: { status: string; error?: string | null; providerName?: string; kind?: string | null; durationSeconds?: number } };
    if (body.generation.status !== 'processing') return { id: generation.id, ...body.generation };
    if (Date.now() > deadline) throw new Error(`generation (${engine}/${mode}) timed out`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

function segment(id: number, text: string, extra?: Partial<{ exaggeration: number; cfgWeight: number }>) {
  return {
    id,
    text,
    purpose: 'intro',
    tone: 'professional',
    speed: 1,
    energy: 'medium',
    emphasis: [] as string[],
    pauseAfterMs: 0,
    ...extra,
  };
}

async function generateSegment(voiceId: string, seg: ReturnType<typeof segment>) {
  const res = await callRoute(segmentRoute, '/api/director/generate-segment', {
    method: 'POST',
    body: { segment: seg, voiceId, quality: 'fast', engine: 'pocket' },
    headers: csrfHeader(),
  });
  const body = await readJson(res) as {
    result: { segmentId: number; status: string; audioKey?: string; audioUrl?: string; durationSeconds?: number; generationTimeMs: number; error?: string };
  };
  return { httpStatus: res.status, ...body.result };
}

/** Stop the Pocket server (its listener PID on :8010) and return its PID. */
function stopPocket(): string {
  const out = execSync('netstat -ano | findstr :8010 | findstr LISTENING').toString();
  const pid = out.trim().split(/\r?\n/)[0].trim().split(/\s+/).pop()!;
  expect(pid).toMatch(/^\d+$/);
  execSync(`taskkill /PID ${pid} /F`);
  return pid;
}

/** Start Pocket the way its own entry point runs, detached. */
function startPocketDetached(): void {
  const child = spawn('python', ['selfhosted/pocket/server.py'], {
    cwd: process.cwd(),
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

async function waitForEngine(base: string, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await engineUp(base)) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

afterEach(() => {
  // The failure gate must never leave the operator without an engine.
  // (waitForEngine below in the gate itself handles the happy path; this is a
  // belt-and-braces check that logs loudly if Pocket is still down.)
  void engineUp('http://127.0.0.1:8010').then((up) => {
    if (!up) console.error('[m19-evidence] WARNING: Pocket (:8010) is DOWN after the suite — restart it with: python selfhosted/pocket/server.py');
  });
});

// ===========================================================================
describe('M19 LIVE ACCEPTANCE — evidence per mission Sections AG/AH', () => {
  it.skipIf(!pocketUp)('GATE A: Pocket real generation — reservation → settlement of actuals × 1.0', async () => {
    const voiceId = await buildReadyVoice('gate-a-pocket@test.local');
    const uid = await userIdFor('gate-a-pocket@test.local');

    const before = await balanceOf(uid);
    const result = await generateAndSettle(voiceId, 'pocket');
    expect(result.status).toBe('complete');
    expect(result.providerName).toBe('pocket');
    const after = await balanceOf(uid);

    // Real usable WAV came out of the real engine.
    const audioRes = await callRoute(generationAudioRoute, `/api/generations/${result.id}/audio`, {}, { id: result.id });
    expect(audioRes.status).toBe(302);
    const stream = await callRoute(storageRoute, audioRes.headers.get('location') ?? '');
    expect(stream.status).toBe(200);
    const info = parseWavInfo(Buffer.from(await stream.arrayBuffer()));
    expect(info.sampleRate).toBe(24000);
    expect(info.durationSeconds).toBeGreaterThan(2);

    // Ledger: one settled GENERATION row, actual seconds × multiplier 1.
    const rows = await ledgerDump('GATE A', uid);
    const entry = rows.find((r) => r.generationId === result.id);
    expect(entry).toBeDefined();
    expect(entry!.operation).toBe('generation');
    expect(entry!.engine).toBe('pocket');
    expect(entry!.status).toBe('settled');
    expect(entry!.multiplier).toBe(1);
    expect(entry!.reservedCredits).toBeGreaterThanOrEqual(1);
    const expectedCharge = Math.max(1, Math.round(info.durationSeconds));
    expect(entry!.settledCredits).toBe(expectedCharge);
    expect(entry!.releasedCredits).toBe(entry!.reservedCredits - entry!.settledCredits);
    expect(after).toBe(before + expectedCharge);
    evidence('GATE A', 'balance reconciliation', { before, settled: expectedCharge, after });
  }, 320_000);

  it.skipIf(!pocketUp)('GATE B: Studio and Director finals both settle on the sole engine × 1.0', async () => {
    const voiceId = await buildReadyVoice('gate-b-final@test.local');
    const uid = await userIdFor('gate-b-final@test.local');

    // Route 1: Studio generation API.
    const beforeStudio = await balanceOf(uid);
    const studio = await generateAndSettle(voiceId, 'pocket');
    expect(studio.status).toBe('complete');
    expect(studio.providerName).toBe('pocket');
    const studioRows = await ledgerDump('GATE B (studio)', uid);
    const studioEntry = studioRows.find((r) => r.generationId === studio.id)!;
    expect(studioEntry.operation).toBe('generation');
    expect(studioEntry.engine).toBe('pocket');
    expect(studioEntry.status).toBe('settled');
    expect(studioEntry.multiplier).toBe(1);
    expect(studioEntry.settledCredits).toBeGreaterThanOrEqual(1);

    // Route 2: Director segment API (a real synthesis, not a cache hit).
    const seg1 = segment(1, 'Director final generation on the sole engine.');
    const dir = await generateSegment(voiceId, seg1);
    expect(dir.httpStatus).toBe(200);
    expect(dir.generationTimeMs).toBeGreaterThan(0);
    const dirRows = await ledgerDump('GATE B (director)', uid);
    const dirEntry = dirRows.filter((r) => r.operation === 'director_generation').pop()!;
    expect(dirEntry.engine).toBe('pocket');
    expect(dirEntry.status).toBe('settled');
    expect(dirEntry.settledCredits).toBe(Math.max(1, Math.round(dir.durationSeconds ?? 0)));

    evidence('GATE B', 'balance reconciliation', {
      afterStudio: beforeStudio + studioEntry.settledCredits,
      afterDirector: await balanceOf(uid),
    });
  }, 320_000);

  it.skipIf(!pocketUp)('GATE C: provider failure → reservation RELEASED, balance restored, no removed-engine fallback, restart → recovery', async () => {
    const voiceId = await buildReadyVoice('gate-c-failure@test.local');
    const uid = await userIdFor('gate-c-failure@test.local');
    const before = await balanceOf(uid);

    // Safely stop Pocket (the sole engine this gate exercises).
    stopPocket();
    evidence('GATE C', 'Pocket stopped for failure injection', { pocketWasUp: pocketUp });
    expect(await waitForEngine('http://127.0.0.1:8010', 1)).toBe(false);

    try {
      const result = await generateAndSettle(voiceId, 'pocket');
      expect(result.status).toBe('failed');
      expect((result.error ?? '')).not.toBe('');

      // Reservation released, balance restored, no synthesis charged.
      const rows = await ledgerDump('GATE C', uid);
      const entry = rows.find((r) => r.generationId === result.id);
      expect(entry).toBeDefined();
      expect(entry!.status).toBe('released');
      expect(entry!.settledCredits).toBe(0);
      expect(entry!.releasedCredits).toBe(entry!.reservedCredits);
      expect(await balanceOf(uid)).toBe(before);

      // No fallback engine synthesized anything: the failed row names Pocket,
      // and no chatterbox/obi/f5 generation exists anywhere for this user.
      expect(result.providerName).toBe('pocket');
      const engines = await prisma.speechGeneration.findMany({ where: { userId: uid }, select: { providerName: true } });
      expect(engines.map((e) => e.providerName)).toEqual(['pocket']);

      // Health reporting stays honest: the sole engine is down and no removed
      // engine appears in the list to compensate.
      const health = await callRoute(enginesRoute, '/api/provider/engines');
      const body = await readJson(health) as { engines: Array<{ id: string; ok: boolean }> };
      expect(body.engines.map((e) => e.id)).toEqual(['pocket']);
      expect(body.engines.find((e) => e.id === 'pocket')!.ok).toBe(false);
    } finally {
      // Restore the engine for the operator no matter what happened above.
      startPocketDetached();
      expect(await waitForEngine('http://127.0.0.1:8010')).toBe(true);
      evidence('GATE C', 'Pocket restarted and healthy');
    }

    // Recovery: the same flow now succeeds through the real engine again.
    const recovered = await generateAndSettle(voiceId, 'pocket');
    expect(recovered.status).toBe('complete');
    expect(recovered.providerName).toBe('pocket');
    const rows = await ledgerDump('GATE C', uid);
    const settled = rows.find((r) => r.generationId === recovered.id);
    expect(settled!.status).toBe('settled');
    expect(settled!.settledCredits).toBeGreaterThanOrEqual(1);
  }, 320_000);

  it.skipIf(!pocketUp)('GATE D+E: Director per-segment accounting — cache hit zero-charge, control change re-charges one segment, forced retry charges once', async () => {
    const voiceId = await buildReadyVoice('gate-de-director@test.local');
    const uid = await userIdFor('gate-de-director@test.local');
    const before = await balanceOf(uid);

    const seg1 = segment(1, 'Welcome to the VoxClone director acceptance walkthrough.');
    const seg2 = segment(2, 'Each narration segment is metered separately by the accounting system.');
    const seg3 = segment(3, 'Cached segments never pay for synthesis twice.');

    // --- First pass: three NEW syntheses (cache misses).
    const r1 = await generateSegment(voiceId, seg1);
    const r2 = await generateSegment(voiceId, seg2);
    const r3 = await generateSegment(voiceId, seg3);
    expect(r1.httpStatus).toBe(200);
    expect(r1.httpStatus).toBe(r2.httpStatus);
    expect(r2.httpStatus).toBe(r3.httpStatus);
    expect(r1.generationTimeMs).toBeGreaterThan(0);
    expect(r2.generationTimeMs).toBeGreaterThan(0);
    expect(r3.generationTimeMs).toBeGreaterThan(0);

    const pass1 = await ledgerDump('GATE E pass 1 (misses)', uid);
    const missRows = pass1.filter((r) => r.operation === 'director_generation');
    expect(missRows.length).toBe(3);
    for (const row of missRows) {
      expect(row.status).toBe('settled');
      expect(row.multiplier).toBe(1);
      const meta = JSON.parse(row.metadata ?? '{}') as { segmentId: number };
      const segDuration = [r1, r2, r3].find((r) => r.segmentId === meta.segmentId)!.durationSeconds ?? 0;
      expect(row.settledCredits).toBe(Math.max(1, Math.round(segDuration)));
    }
    const afterPass1 = await balanceOf(uid);
    expect(afterPass1).toBe(before + missRows.reduce((s, r) => s + r.settledCredits, 0));

    // --- Identical regeneration: ALL segments are cache hits → zero new
    // synthesis, ZERO new charges (no new ledger rows at all).
    const h1 = await generateSegment(voiceId, seg1);
    const h2 = await generateSegment(voiceId, seg2);
    const h3 = await generateSegment(voiceId, seg3);
    expect(h1.audioKey).toBe(r1.audioKey);
    expect(h2.audioKey).toBe(r2.audioKey);
    expect(h3.audioKey).toBe(r3.audioKey);
    expect(h1.generationTimeMs).toBe(0);
    expect(h2.generationTimeMs).toBe(0);
    expect(h3.generationTimeMs).toBe(0);

    const pass2 = await ledgerDump('GATE D (cache hits)', uid);
    expect(pass2.filter((r) => r.operation === 'director_generation').length).toBe(3);
    expect(await balanceOf(uid)).toBe(afterPass1);
    evidence('GATE D', 'cache-hit zero-charge proof', {
      balanceAfterMisses: afterPass1,
      balanceAfterThreeHits: await balanceOf(uid),
      newLedgerRowsFromHits: 0,
    });

    // --- Control change on ONE segment: exactly one new synthesis and one
    // new charge; siblings 1 and 3 stay cached/free. (Segment speed is part
    // of the fingerprint and re-routes the synthesis.)
    const seg2Changed = { ...seg2, speed: 0.9 };
    const c2 = await generateSegment(voiceId, seg2Changed);
    expect(c2.generationTimeMs).toBeGreaterThan(0);
    expect(c2.audioKey).not.toBe(r2.audioKey);

    const pass3 = await ledgerDump('GATE E (control change)', uid);
    const newRows = pass3.filter((r) => r.operation === 'director_generation').length;
    expect(newRows).toBe(4); // 3 misses + exactly 1 re-synthesis
    const newest = pass3[pass3.length - 1];
    expect(JSON.parse(newest.metadata ?? '{}').segmentId).toBe(2);
    expect(newest.settledCredits).toBe(Math.max(1, Math.round(c2.durationSeconds ?? 0)));
    const afterControlChange = await balanceOf(uid);
    expect(afterControlChange).toBe(afterPass1 + newest.settledCredits);

    // --- Failed-segment retry analogue: forced regeneration of segment 3
    // charges once for the NEW synthesis (idempotency key gains ':force').
    const f3 = await generateSegment(voiceId, { ...seg3, id: 3 });
    void f3; // same fingerprint → cache hit; the forced retry below bypasses it
    const forced = await callRoute(segmentRoute, '/api/director/generate-segment', {
      method: 'POST',
      body: { segment: seg3, voiceId, quality: 'fast', engine: 'pocket', forceRegenerate: true },
      headers: csrfHeader(),
    });
    expect(forced.status).toBe(200);
    const forcedBody = (await readJson(forced)) as { result: { generationTimeMs: number; durationSeconds?: number } };
    expect(forcedBody.result.generationTimeMs).toBeGreaterThan(0);

    const pass4 = await ledgerDump('GATE E (forced retry)', uid);
    const directorRows = pass4.filter((r) => r.operation === 'director_generation');
    expect(directorRows.length).toBe(5); // 3 misses + control change + forced retry
    const forcedRow = pass4[pass4.length - 1];
    expect(JSON.parse(forcedRow.metadata ?? '{}').forceRegenerate).toBe(true);
    expect(forcedRow.settledCredits).toBe(Math.max(1, Math.round(forcedBody.result.durationSeconds ?? 0)));
    evidence('GATE E', 'final balance reconciliation', {
      afterPass1,
      afterControlChange,
      afterForcedRetry: await balanceOf(uid),
    });
  }, 640_000);

  it.skipIf(!pocketUp)('GATE F: Preview accounting — PREVIEW on Pocket at 0.2×; final stays GENERATION on Pocket at 1.0×', async () => {
    const voiceId = await buildReadyVoice('gate-f-preview@test.local');
    const uid = await userIdFor('gate-f-preview@test.local');
    const profileBefore = await prisma.voiceProfile.findUniqueOrThrow({ where: { id: voiceId } });

    // Preview: Pocket executes at the preview multiplier.
    const preview = await generateAndSettle(voiceId, 'pocket', 'preview');
    expect(preview.status).toBe('complete');
    expect(preview.kind).toBe('preview');
    expect(preview.providerName).toBe('pocket');

    // Selected engine fields are untouched by the preview.
    const profileAfter = await prisma.voiceProfile.findUniqueOrThrow({ where: { id: voiceId } });
    expect(profileAfter.providerName).toBe(profileBefore.providerName);
    expect(profileAfter.providerProfileId).toBe(profileBefore.providerProfileId);

    // Final generation: also Pocket, at the full multiplier.
    const final = await generateAndSettle(voiceId, 'pocket', 'final');
    expect(final.status).toBe('complete');
    expect(final.providerName).toBe('pocket');

    const rows = await ledgerDump('GATE F', uid);
    const previewRow = rows.find((r) => r.generationId === preview.id);
    const finalRow = rows.find((r) => r.generationId === final.id);
    expect(previewRow!.operation).toBe('preview');
    expect(previewRow!.engine).toBe('pocket');
    expect(previewRow!.multiplier).toBe(0.2);
    const previewInfo = preview.durationSeconds ?? 0;
    expect(previewRow!.settledCredits).toBe(Math.max(1, Math.round(previewInfo * 0.2)));
    expect(finalRow!.operation).toBe('generation');
    expect(finalRow!.engine).toBe('pocket');
    expect(finalRow!.multiplier).toBe(1);
  }, 640_000);

  it.skipIf(!pocketUp)('GATE G: Free plan — provisioning, permitted generation consumes, removed engines rejected truthfully', async () => {
    // Provisioning: every registration lands on FREE/active with a live period.
    const voiceId = await buildReadyVoice('gate-g-free@test.local');
    const uid = await userIdFor('gate-g-free@test.local');
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { userId: uid } });
    expect(sub.planId).toBe('FREE');
    expect(sub.status).toBe('active');
    expect(sub.currentPeriodEnd.getTime()).toBeGreaterThan(Date.now());
    evidence('GATE G', 'FREE provisioning', { planId: sub.planId, status: sub.status, periodEnd: sub.currentPeriodEnd });

    // Permitted generation succeeds and consumes from the 600-credit allowance.
    const before = await balanceOf(uid);
    const result = await generateAndSettle(voiceId, 'pocket');
    expect(result.status).toBe('complete');
    const rows = await ledgerDump('GATE G', uid);
    const entry = rows.find((r) => r.generationId === result.id)!;
    expect(entry.settledCredits).toBeGreaterThanOrEqual(1);
    expect(await balanceOf(uid)).toBe(before + entry.settledCredits);

    // Voice limit: FREE allows 1 voice and it is used — creation is denied
    // with the structured reason the UI renders.
    const denied = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: { name: 'Second Voice', speakerName: 'Acceptance Speaker', language: 'en-US' },
      headers: csrfHeader(),
    });
    expect(denied.status).toBe(403);
    const denialBody = await readJson(denied) as { error: { code: string; details?: { used: number; limit: number } } };
    expect(denialBody.error.code).toBe('VOICE_LIMIT_REACHED');
    expect(denialBody.error.details).toMatchObject({ used: 1, limit: 1 });
    evidence('GATE G', 'voice-limit denial', denialBody.error);

    // Removed engines: no request may select them — the schema rejects with
    // 400 before any routing/entitlement evaluation can happen.
    for (const removed of ['chatterbox', 'obi']) {
      const res = await callRoute(generateRoute, `/api/voices/${voiceId}/generate`, {
        method: 'POST',
        body: {
          voiceProfileId: voiceId,
          text: 'A removed engine must never execute for any plan.',
          language: 'en-US',
          speed: 1,
          stability: 0.5,
          outputFormat: 'wav',
          mode: 'final',
          engine: removed,
        },
        headers: csrfHeader(),
      }, { id: voiceId });
      expect(res.status).toBe(400);
    }
    evidence('GATE G', 'removed engines rejected with 400', { engines: ['chatterbox', 'obi'], status: 400 });

    // The read surface reports the state truthfully for the UI.
    const read = await callRoute(subscriptionRoute, '/api/subscription');
    const readBody = await readJson(read) as { usage: { allowanceCredits: number; usedCredits: number }; voices: { used: number; limit: number } };
    expect(readBody.usage.allowanceCredits).toBe(600);
    expect(readBody.usage.usedCredits).toBe(await balanceOf(uid));
    expect(readBody.voices).toEqual({ used: 1, limit: 1 });
  }, 320_000);

  it('GATE H: admin plan change — enforcement honors FREE→PRO→FREE immediately, fully audited, no data loss', async () => {
    const { email } = await registerUser({ email: 'gate-h-plan@test.local' });
    const uid = await userIdFor(email);
    await prisma.voiceProfile.create({ data: { userId: uid, name: 'Kept Voice', speakerName: 'Acceptance Speaker' } });

    // Promote a separate operator to admin (the Section U actor). The plan
    // change is always admin-driven; voice creations below are performed AS
    // THE TARGET USER so the immediate-entitlement proof is real.
    const adminEmail = 'gate-h-admin@test.local';
    cookieStore.clear();
    await registerUser({ email: adminEmail });
    await prisma.user.update({ where: { email: adminEmail }, data: { role: 'admin' } });

    const loginAs = async (who: string) => {
      cookieStore.clear();
      const { POST: loginRoute } = await import('@/app/api/auth/login/route');
      const res = await callRoute(loginRoute, '/api/auth/login', {
        method: 'POST',
        body: { email: who, password: 'password-1234' },
      });
      expect(res.status).toBe(200);
    };
    const change = async (planId: string) => {
      await loginAs(adminEmail);
      const res = await callRoute(adminSubRoute, '/api/admin/users/[id]/subscription', {
        method: 'POST',
        body: { action: 'change_plan', planId },
        headers: csrfHeader(),
      }, { id: uid });
      expect(res.status).toBe(200);
      return readJson(res);
    };

    // FREE → PRO
    await change('PRO');
    let summary = await prisma.subscription.findUniqueOrThrow({ where: { userId: uid } });
    expect(summary.planId).toBe('PRO');
    // Enforcement honors it immediately: as the target user, the second voice
    // now passes the plan limit that denied FREE.
    await loginAs(email);
    const upgradedVoice = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: { name: 'Upgraded Voice', speakerName: 'Acceptance Speaker', language: 'en-US' },
      headers: csrfHeader(),
    });
    expect(upgradedVoice.status).toBe(201);

    // PRO → FREE
    await change('FREE');
    summary = await prisma.subscription.findUniqueOrThrow({ where: { userId: uid } });
    expect(summary.planId).toBe('FREE');
    // Downgrade never deletes data: both voices survive; a third is denied.
    const voices = await prisma.voiceProfile.count({ where: { userId: uid, deletedAt: null } });
    expect(voices).toBe(2);
    await loginAs(email);
    const downgradedDenial = await callRoute(createVoiceRoute, '/api/voices', {
      method: 'POST',
      body: { name: 'Third Voice', speakerName: 'Acceptance Speaker', language: 'en-US' },
      headers: csrfHeader(),
    });
    expect(downgradedDenial.status).toBe(403);
    expect(((await readJson(downgradedDenial)) as { error: { code: string; details?: { used: number; limit: number } } }).error.details)
      .toMatchObject({ used: 2, limit: 1 });

    // Auditability: ledger ADJUSTMENT rows for both directions + audit events.
    const rows = await ledgerDump('GATE H', uid);
    const adjustments = rows.filter((r) => r.operation === 'adjustment');
    expect(adjustments.length).toBe(2);
    const kinds = adjustments.map((r) => JSON.parse(r.metadata ?? '{}') as { kind?: string; from?: string; to?: string });
    expect(kinds).toContainEqual(expect.objectContaining({ kind: 'plan_change', from: 'FREE', to: 'PRO' }));
    expect(kinds).toContainEqual(expect.objectContaining({ kind: 'plan_change', from: 'PRO', to: 'FREE' }));
    const events = await prisma.auditEvent.findMany({
      where: { action: { in: ['admin.subscription_plan_changed'] } },
      orderBy: { createdAt: 'asc' },
    });
    expect(events.length).toBe(2);
    evidence('GATE H', 'audit events', events.map((e) => ({ action: e.action, metadata: e.metadata })));
  }, 120_000);
});
