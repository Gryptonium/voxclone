import { beforeEach, describe, expect, it } from 'vitest';
import { callRoute, cookieStore, csrfHeader, readJson, registerUser, resetDb } from './helpers';
import { prisma } from '@/lib/db';
import { loadPronunciationDictionary } from '@/lib/pronunciation-loader';
import { GET as listRoute, POST as upsertRoute } from '@/app/api/pronunciations/route';
import { DELETE as deleteRoute } from '@/app/api/pronunciations/[id]/route';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

describe('per-user pronunciation overrides', () => {
  it('upserts (lowercasing the word), lists, and deletes for the caller only', async () => {
    const { email } = await registerUser();

    const create = await callRoute(upsertRoute, '/api/pronunciations', {
      method: 'POST',
      headers: csrfHeader(),
      body: { word: 'NVIDIA', replacement: 'en-vee-dee-uh' },
    });
    expect(create.status).toBe(201);
    const created = await readJson(create);
    expect(created.override.word).toBe('nvidia');
    expect(created.override.replacement).toBe('en-vee-dee-uh');

    // Upserting the same word replaces the spelling instead of duplicating.
    const update = await callRoute(upsertRoute, '/api/pronunciations', {
      method: 'POST',
      headers: csrfHeader(),
      body: { word: 'nvidia', replacement: 'nuh-vid-ee-uh' },
    });
    expect(update.status).toBe(201);

    const list = await callRoute(listRoute, '/api/pronunciations');
    const listed = await readJson(list);
    expect(listed.overrides).toHaveLength(1);
    expect(listed.overrides[0].word).toBe('nvidia');
    expect(listed.overrides[0].replacement).toBe('nuh-vid-ee-uh');
    // The built-in dictionary is surfaced for display/editing in the UI.
    expect(listed.builtins).toMatchObject({ nvidia: 'en-vee-dee-uh', 'e.g.': 'for example' });

    const del = await callRoute(
      deleteRoute,
      `/api/pronunciations/${listed.overrides[0].id}`,
      { method: 'DELETE', headers: csrfHeader() },
      { id: listed.overrides[0].id }
    );
    expect(del.status).toBe(204);
    const after = await readJson(await callRoute(listRoute, '/api/pronunciations'));
    expect(after.overrides).toHaveLength(0);
  });

  it('rejects invalid words and replacements', async () => {
    await registerUser();
    const bad = await callRoute(upsertRoute, '/api/pronunciations', {
      method: 'POST',
      headers: csrfHeader(),
      body: { word: 'bad word!', replacement: 'x' },
    });
    expect(bad.status).toBe(400);
  });

  it('merges user overrides over the built-in dictionary in loadPronunciationDictionary', async () => {
    const { email } = await registerUser();
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    await callRoute(upsertRoute, '/api/pronunciations', {
      method: 'POST',
      headers: csrfHeader(),
      body: { word: 'asap', replacement: 'aye ess aye pee' },
    });

    const dict = await loadPronunciationDictionary(user.id);
    // User override wins…
    expect(dict.asap).toBe('aye ess aye pee');
    // …and built-in defaults are still present.
    expect(dict['e.g.']).toBe('for example');
    expect(dict.nvidia).toBe('en-vee-dee-uh');

    // Another user's dictionary is untouched.
    const { email: email2 } = await registerUser();
    const user2 = await prisma.user.findUniqueOrThrow({ where: { email: email2 } });
    const dict2 = await loadPronunciationDictionary(user2.id);
    expect(dict2.asap).toBe('ay ess ay pee');
  });
});
