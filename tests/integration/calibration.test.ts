import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { getSynthesisCalibration, resetSynthesisCalibrationCache } from '@/lib/synthesis-calibration';
import { callRoute, cookieStore, readJson, registerUser, resetDb } from './helpers';
import { GET as listGenerationsRoute } from '@/app/api/generations/route';

beforeEach(async () => {
  cookieStore.clear();
  resetSynthesisCalibrationCache();
  await resetDb();
});

async function insertMeasuredGeneration(userId: string, row: { textLength: number; quality: string; synthesisSeconds: number }) {
  return prisma.speechGeneration.create({
    data: {
      userId,
      voiceProfileName: 'Calibration Voice',
      text: 'x'.repeat(row.textLength),
      textLength: row.textLength,
      language: 'en-US',
      speed: 1,
      stability: 0.5,
      quality: row.quality,
      synthesisSeconds: row.synthesisSeconds,
      outputFormat: 'wav',
      storageKey: `users/${userId}/generations/cal-${Math.random().toString(36).slice(2)}.wav`,
      sizeBytes: 1000,
      durationSeconds: 3,
      providerName: 'f5tts', // legacy-engine rows: the calibration query targets the historical namespace
      disclosureIncluded: true,
      status: 'complete',
    },
  });
}

describe('synthesis calibration (measured local throughput)', () => {
  it('returns a measured calibration from completed legacy-engine rows', async () => {
    const { res } = await registerUser({ email: 'cal@test.dev' });
    expect(res.status).toBe(201);
    const userId = (await prisma.user.findUnique({ where: { email: 'cal@test.dev' } }))!.id;

    // rate = (synthesisSeconds - 2) / (chars * passes): fast(2) x2 and balanced(4)
    await insertMeasuredGeneration(userId, { textLength: 24, quality: 'fast', synthesisSeconds: 26 }); // 0.5
    await insertMeasuredGeneration(userId, { textLength: 50, quality: 'fast', synthesisSeconds: 102 }); // 1.0
    await insertMeasuredGeneration(userId, { textLength: 24, quality: 'balanced', synthesisSeconds: 74 }); // 0.75
    // A row without a measured time must be ignored.
    await prisma.speechGeneration.create({
      data: {
        userId,
        text: 'no measurement here',
        textLength: 20,
        storageKey: `users/${userId}/generations/unmeasured.wav`,
        sizeBytes: 100,
        durationSeconds: 1,
        providerName: 'f5tts', // legacy-engine rows: the calibration query targets the historical namespace
        status: 'complete',
      },
    });

    const cal = await getSynthesisCalibration();
    expect(cal.measured).toBe(true);
    expect(cal.samples).toBe(3);
    // median of [0.5, 0.75, 1.0]
    expect(cal.secondsPerCharPerStep).toBeCloseTo(0.75, 3);

    // The generations list endpoint surfaces the same calibration for the UI.
    const list = await callRoute(listGenerationsRoute, '/api/generations?limit=5');
    expect(list.status).toBe(200);
    const body = (await readJson(list)) as { estimate?: typeof cal };
    expect(body.estimate?.measured).toBe(true);
    expect(body.estimate?.secondsPerCharPerStep).toBeCloseTo(0.75, 3);
  });

  it('reports the fallback calibration while no measured generations exist', async () => {
    await registerUser({ email: 'cold@test.dev' });
    const cal = await getSynthesisCalibration();
    expect(cal.measured).toBe(false);
    expect(cal.samples).toBe(0);
  });
});
