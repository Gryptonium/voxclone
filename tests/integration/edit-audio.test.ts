import { beforeEach, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prisma } from '@/lib/db';
import { synthesizeSpeech } from '@/lib/audio';
import { cookieStore, readJson, registerUser, resetDb } from './helpers';
import { POST as editRoute } from '@/app/api/generations/[id]/edit/route';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
});

async function insertParent(userId: string): Promise<{ id: string }> {
  return prisma.speechGeneration.create({
    data: {
      userId,
      voiceProfileName: 'Editor Voice',
      text: 'A sentence long enough to pass validation here.',
      textLength: 46,
      language: 'en-US',
      speed: 1,
      stability: 0.5,
      quality: 'balanced',
      outputFormat: 'wav',
      storageKey: `users/${userId}/generations/parent-${Math.random().toString(36).slice(2)}.wav`,
      sizeBytes: 100,
      durationSeconds: 2.5,
      providerName: 'mock',
      disclosureIncluded: true,
      status: 'complete',
    },
  });
}

function postEditedWav(generationId: string, wav: Buffer, query: string): Promise<Response> {
  const req = new Request(`http://localhost:3000/api/generations/${generationId}/edit${query}`, {
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
      'content-type': 'audio/wav',
      'x-csrf-token': cookieStore.getValue('vc_csrf') ?? '',
    },
    body: new Uint8Array(wav),
  });
  return editRoute(req, { params: Promise.resolve({ id: generationId }) });
}

function editedWav(): Buffer {
  return synthesizeSpeech({ text: 'This is edited audio for the test.', includeDisclosure: false }).buffer;
}

describe('audio editor save/export (WAV + MP3)', () => {
  it('saves an edited WAV as a new generation row', async () => {
    const { res } = await registerUser({ email: 'edit-wav@test.dev' });
    expect(res.status).toBe(201);
    const user = await prisma.user.findUnique({ where: { email: 'edit-wav@test.dev' } });
    const parent = await insertParent(user!.id);

    const response = await postEditedWav(parent.id, editedWav(), '');
    expect(response.status).toBe(200);
    const body = (await readJson(response)) as {
      generation: { id: string; outputFormat: string; parentGenerationId: string; durationSeconds: number };
    };
    expect(body.generation.outputFormat).toBe('wav');
    expect(body.generation.parentGenerationId).toBe(parent.id);
    expect(body.generation.durationSeconds).toBeGreaterThan(0);
  });

  it('transcodes to MP3 when saving with format=mp3', async () => {
    const { res } = await registerUser({ email: 'edit-mp3@test.dev' });
    expect(res.status).toBe(201);
    const user = await prisma.user.findUnique({ where: { email: 'edit-mp3@test.dev' } });
    const parent = await insertParent(user!.id);

    const response = await postEditedWav(parent.id, editedWav(), '?format=mp3');
    expect(response.status).toBe(200);
    const body = (await readJson(response)) as { generation: { outputFormat: string; storageKey: string } };
    expect(body.generation.outputFormat).toBe('mp3');
    // The stored file is a real MP3 with the AI-disclosure ID3 metadata.
    const stored = await readFile(join('tests/.tmp-storage', body.generation.storageKey));
    expect(stored.subarray(0, 3).toString('latin1')).toBe('ID3');
    expect(stored.includes(Buffer.from('VoxClone Studio 1.0', 'latin1'))).toBe(true);
  });

  it('returns converted bytes for download without creating a row', async () => {
    const { res } = await registerUser({ email: 'edit-dl@test.dev' });
    expect(res.status).toBe(201);
    const user = await prisma.user.findUnique({ where: { email: 'edit-dl@test.dev' } });
    const parent = await insertParent(user!.id);
    const before = await prisma.speechGeneration.count({ where: { parentGenerationId: parent.id } });

    const response = await postEditedWav(parent.id, editedWav(), '?format=mp3&download=1');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('audio/mpeg');
    expect(response.headers.get('content-disposition')).toContain('.mp3');
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.subarray(0, 3).toString('latin1')).toBe('ID3');

    const after = await prisma.speechGeneration.count({ where: { parentGenerationId: parent.id } });
    expect(after).toBe(before);
  });

  it('rejects non-WAV uploads', async () => {
    const { res } = await registerUser({ email: 'edit-bad@test.dev' });
    expect(res.status).toBe(201);
    const user = await prisma.user.findUnique({ where: { email: 'edit-bad@test.dev' } });
    const parent = await insertParent(user!.id);

    const req = new Request(`http://localhost:3000/api/generations/${parent.id}/edit`, {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'content-type': 'audio/mpeg',
        'x-csrf-token': cookieStore.getValue('vc_csrf') ?? '',
      },
      body: new Uint8Array(Buffer.from('definitely not a wav file')),
    });
    const response = await editRoute(req, { params: Promise.resolve({ id: parent.id }) });
    expect(response.status).toBe(415);
  });
});
