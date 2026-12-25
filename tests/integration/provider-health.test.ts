import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, readJson, resetDb } from './helpers';
import { GET as healthRoute } from '@/app/api/provider/health/route';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

describe('provider health endpoint', () => {
  it('reports the mock provider as local=false, ok=true (no health() → assumed up)', async () => {
    const res = await callRoute(healthRoute, '/api/provider/health');
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.provider).toBe('mock');
    expect(body.local).toBe(false);
    expect(body.ok).toBe(true);
    expect(body.displayName).toContain('Mock');
  });
});
