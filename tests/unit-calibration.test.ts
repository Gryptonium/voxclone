import { beforeEach, describe, expect, it, vi } from 'vitest';

// The calibration module queries the DB through src/lib/db; replace prisma
// with a controllable stub. The module is re-imported per test (resetModules)
// so its 30s TTL cache cannot leak between assertions.
vi.mock('@/lib/db', () => ({
  prisma: {
    speechGeneration: {
      findMany: vi.fn(),
    },
  },
}));

import { prisma } from '@/lib/db';
import { DEFAULT_SYNTHESIS_CALIBRATION } from '@/lib/synthesis-progress';

type Row = { textLength: number; quality: string; synthesisSeconds: number };

function stubRows(rows: Row[]): void {
  vi.mocked(prisma.speechGeneration.findMany).mockResolvedValue(rows as never);
}

async function freshCalibration(): Promise<typeof import('@/lib/synthesis-calibration')> {
  vi.resetModules();
  return import('@/lib/synthesis-calibration');
}

describe('getSynthesisCalibration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('falls back to the built-in defaults until enough generations are measured', async () => {
    stubRows([]);
    const { getSynthesisCalibration } = await freshCalibration();
    const cal = await getSynthesisCalibration();
    expect(cal.measured).toBe(false);
    expect(cal.secondsPerCharPerStep).toBe(DEFAULT_SYNTHESIS_CALIBRATION.secondsPerCharPerStep);
    expect(cal.samples).toBe(0);

    // One measured row is not enough (MIN_SAMPLES = 2) -> still fallback.
    stubRows([{ textLength: 24, quality: 'fast', synthesisSeconds: 110 }]);
    const { getSynthesisCalibration: again } = await freshCalibration();
    const stillFallback = await again();
    expect(stillFallback.measured).toBe(false);
  });

  it('computes the median seconds-per-char-per-step from measured rows', async () => {
    // rate = (synthesisSeconds - 2 overhead) / (chars * passes)
    // fast(2 passes): (26-2)/(24*2) = 0.5 | balanced(4 passes): (74-2)/(24*4) = 0.75
    // fast(2 passes): (102-2)/(50*2) = 1.0 -> sorted median = 0.75
    stubRows([
      { textLength: 24, quality: 'fast', synthesisSeconds: 26 },
      { textLength: 24, quality: 'balanced', synthesisSeconds: 74 },
      { textLength: 50, quality: 'fast', synthesisSeconds: 102 },
    ]);
    const { getSynthesisCalibration } = await freshCalibration();
    const cal = await getSynthesisCalibration();
    expect(cal.measured).toBe(true);
    expect(cal.samples).toBe(3);
    expect(cal.secondsPerCharPerStep).toBeCloseTo(0.75, 3);
  });

  it('ignores implausible rates and rows without a measured time', async () => {
    stubRows([
      { textLength: 24, quality: 'fast', synthesisSeconds: 50 }, // (50-2)/48 = 1.0 (fine)
      { textLength: 24, quality: 'fast', synthesisSeconds: 74 }, // (74-2)/48 = 1.5 (fine)
      { textLength: 24, quality: 'fast', synthesisSeconds: 98 }, // (98-2)/48 = 2.0 (fine)
      { textLength: 24, quality: 'fast', synthesisSeconds: 10_000 }, // rate ~208 -> rejected
      { textLength: 24, quality: 'fast', synthesisSeconds: 2 }, // <= 2s overhead -> rejected
    ]);
    const { getSynthesisCalibration } = await freshCalibration();
    const cal = await getSynthesisCalibration();
    // Three valid samples -> calibrated; median of [1.0, 1.5, 2.0] = 1.5
    expect(cal.measured).toBe(true);
    expect(cal.samples).toBe(3);
    expect(cal.secondsPerCharPerStep).toBeCloseTo(1.5, 3);
  });
});
