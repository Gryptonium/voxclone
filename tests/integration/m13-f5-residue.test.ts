/**
 * M13 F5-TTS residue cleanup — delivery resolver contract.
 *
 * The legacy 'f5tts' engine value was removed from the /api/delivery/resolve
 * schema; these tests pin the removal (reject) and the approved-engine path
 * (still resolves via the keyword resolver).
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { POST as resolveRoute } from '@/app/api/delivery/resolve/route';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

describe('POST /api/delivery/resolve (M13 engine contract)', () => {
  it('rejects the removed legacy engine id', async () => {
    await registerUser();
    const res = await callRoute(resolveRoute, '/api/delivery/resolve', {
      method: 'POST',
      body: { instructions: 'calm', engine: 'f5tts' },
      headers: csrfHeader(),
    });
    expect(res.status).toBe(400);
  });

  it('still resolves delivery instructions for the voice engine', async () => {
    await registerUser();
    const res = await callRoute(resolveRoute, '/api/delivery/resolve', {
      method: 'POST',
      body: { instructions: 'Calm professional instructor, slightly slow, with natural pauses.', engine: 'pocket' },
      headers: csrfHeader(),
    });
    expect(res.status).toBe(200);
    const body = (await readJson(res)) as { source: string; resolved: { speed?: number; pauseProfile?: string } };
    expect(body.source).toBe('keyword');
    expect(body.resolved.speed).toBeCloseTo(0.92, 2);
    expect(body.resolved.pauseProfile).toBe('natural');
  });
});
