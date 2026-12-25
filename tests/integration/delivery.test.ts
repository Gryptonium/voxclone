import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { POST as resolveRoute } from '@/app/api/delivery/resolve/route';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

describe('POST /api/delivery/resolve', () => {
  it('returns an empty result for blank instructions', async () => {
    await registerUser();
    const res = await callRoute(resolveRoute, '/api/delivery/resolve', {
      method: 'POST',
      body: { instructions: '' },
      headers: csrfHeader(),
    });
    expect(res.status).toBe(200);
    const body = (await readJson(res)) as { source: string; resolved: { matched: string[] } };
    expect(body.source).toBe('none');
    expect(body.resolved.matched).toEqual([]);
  });

  it('resolves instructions via the keyword fallback when Ollama is unavailable', async () => {
    await registerUser();
    const res = await callRoute(resolveRoute, '/api/delivery/resolve', {
      method: 'POST',
      body: { instructions: 'Calm professional instructor, slightly slow, with natural pauses.' },
      headers: csrfHeader(),
    });
    expect(res.status).toBe(200);
    const body = (await readJson(res)) as {
      source: string;
      fallback: boolean;
      resolved: { style?: string; speed?: number; pauseProfile?: string; matched: string[] };
    };
    // Tests pin OLLAMA_URL to a closed port, so the keyword resolver runs.
    expect(body.source).toBe('keyword');
    expect(body.fallback).toBe(true);
    expect(body.resolved.style).toBe('calm');
    expect(body.resolved.speed).toBeCloseTo(0.92, 2);
    expect(body.resolved.pauseProfile).toBe('natural');
  });

  it('rejects oversized instructions', async () => {
    await registerUser();
    const res = await callRoute(resolveRoute, '/api/delivery/resolve', {
      method: 'POST',
      body: { instructions: 'x'.repeat(2500) },
      headers: csrfHeader(),
    });
    expect(res.status).toBe(400);
  });

  it('requires authentication', async () => {
    const res = await callRoute(resolveRoute, '/api/delivery/resolve', {
      method: 'POST',
      body: { instructions: 'slow' },
    });
    expect(res.status).toBe(401);
  });
});
