import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { cookieStore, registerUser, resetDb } from './helpers';
import { prisma } from '@/lib/db';
import { getStorage } from '@/lib/storage';
import { synthesizeForJob, type GenerationJobPayload } from '@/lib/services/generation-job';
import { settleGenerationJob } from '@/lib/services/generation';

// M19b Task 7 — a generation is two halves: synthesizeForJob makes and stores
// the audio without touching the database (a generation node runs it on the
// hosted site), settleGenerationJob records the outcome where the database
// is. The end-to-end local path is covered, unchanged, by generation.test.ts
// and m19-enforcement.test.ts.

// A scripted engine, so outcomes (disclosure, failure) are under test control.
const engine = vi.hoisted(() => ({
  disclosureApplied: true as boolean | undefined,
  failSynthesis: false,
  failRegistration: false,
  registered: [] as string[],
}));

vi.mock('@/lib/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/providers')>();
  return {
    ...actual,
    getProviderForEngine: () => ({
      id: 'scripted',
      async createVoiceProfile(input: { samples: Array<{ id: string; readAudio: () => Promise<Buffer> }> }) {
        if (engine.failRegistration) throw new Error('engine refused the sample');
        await input.samples[0].readAudio();
        engine.registered.push(input.samples[0].id);
        return { providerProfileId: 'engine-voice-1', status: { status: 'ready' } };
      },
      async generateSpeech() {
        if (engine.failSynthesis) throw new Error('engine crashed');
        return {
          audio: Buffer.from('RIFF-fake-audio'),
          format: 'wav',
          durationSeconds: 2.345,
          audibleDisclosureApplied: engine.disclosureApplied,
        };
      },
    }),
  };
});

function payload(over: Partial<GenerationJobPayload> = {}): GenerationJobPayload {
  return {
    generationId: randomUUID(),
    userId: randomUUID(),
    engine: 'scripted',
    providerProfileId: 'engine-voice-1',
    registration: null,
    synthesisText: 'Hello from the generation node.',
    input: {
      voiceProfileId: 'v',
      text: 'Hello from the generation node.',
      language: 'en-US',
      speed: 1,
      stability: 0.5,
      outputFormat: 'wav',
    },
    includeDisclosure: true,
    requireDisclosure: false,
    ...over,
  };
}

beforeEach(() => {
  engine.disclosureApplied = true;
  engine.failSynthesis = false;
  engine.failRegistration = false;
  engine.registered = [];
});

describe('synthesizeForJob', () => {
  it('never imports Prisma or the database module', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'lib', 'services', 'generation-job.ts'), 'utf8');
    const imports = src.match(/^import[^;]+;/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((line) => /@prisma\/client|['"]\.\.\/db['"]|@\/lib\/db/.test(line))).toEqual([]);
  });

  it('stores the audio and reports the outcome', async () => {
    const p = payload();
    const out = await synthesizeForJob(p);
    expect(out).toMatchObject({ ok: true, format: 'wav', durationSeconds: 2.345, disclosureApplied: true, registration: null });
    if (!out.ok) throw new Error('unreachable');
    expect(out.storageKey).toMatch(new RegExp(`^users/${p.userId}/generations/[0-9a-f-]+\\.wav$`));
    expect((await getStorage().get(out.storageKey))?.body.toString()).toBe('RIFF-fake-audio');
  });

  it('registers an unregistered voice from the payload sample first', async () => {
    const userId = randomUUID();
    const sampleKey = `users/${userId}/voices/${randomUUID()}/samples/${randomUUID()}.wav`;
    await getStorage().put(sampleKey, Buffer.from('reference'), 'audio/wav');
    const out = await synthesizeForJob(
      payload({
        userId,
        providerProfileId: null,
        registration: {
          voiceProfileId: 'v',
          name: 'Voice',
          speakerName: 'Jane Doe',
          sample: { id: 'sample-1', storageKey: sampleKey, durationSeconds: 12, format: 'wav' },
        },
      })
    );
    expect(engine.registered).toEqual(['sample-1']);
    expect(out).toMatchObject({ ok: true, registration: { engine: 'scripted', providerProfileId: 'engine-voice-1' } });
  });

  it('fails registration when the voice has no ready sample', async () => {
    const out = await synthesizeForJob(
      payload({ providerProfileId: null, registration: { voiceProfileId: 'v', name: 'V', speakerName: 'J', sample: null } })
    );
    expect(out).toMatchObject({ ok: false, code: 'VOICE_REGISTRATION_FAILED' });
  });

  it('keeps a successful registration on the failure when synthesis then fails', async () => {
    const userId = randomUUID();
    const sampleKey = `users/${userId}/voices/${randomUUID()}/samples/${randomUUID()}.wav`;
    await getStorage().put(sampleKey, Buffer.from('reference'), 'audio/wav');
    engine.failSynthesis = true;
    const out = await synthesizeForJob(
      payload({
        userId,
        providerProfileId: null,
        registration: {
          voiceProfileId: 'v',
          name: 'V',
          speakerName: 'J',
          sample: { id: 's', storageKey: sampleKey, durationSeconds: 5, format: 'wav' },
        },
      })
    );
    expect(out).toMatchObject({
      ok: false,
      code: 'SYNTHESIS_FAILED',
      message: 'engine crashed',
      registration: { engine: 'scripted', providerProfileId: 'engine-voice-1' },
    });
  });

  it('hosted: refuses audio whose requested disclosure was not confirmed', async () => {
    for (const applied of [false, undefined]) {
      engine.disclosureApplied = applied;
      const out = await synthesizeForJob(payload({ requireDisclosure: true }));
      expect(out).toMatchObject({ ok: false, code: 'DISCLOSURE_UNAVAILABLE' });
    }
  });

  it('locally: records what the provider applied instead of failing', async () => {
    engine.disclosureApplied = false;
    expect(await synthesizeForJob(payload({ requireDisclosure: false }))).toMatchObject({
      ok: true,
      disclosureApplied: false,
    });
  });
});

describe('settleGenerationJob', () => {
  let userId: string;
  let voiceProfileId: string;

  beforeEach(async () => {
    cookieStore.clear();
    await resetDb();
    await registerUser({ email: 'split@test.dev' });
    userId = (await prisma.user.findUniqueOrThrow({ where: { email: 'split@test.dev' } })).id;
    voiceProfileId = (
      await prisma.voiceProfile.create({
        data: {
          userId,
          name: 'Split voice',
          speakerName: 'Jane Doe',
          language: 'en-US',
          providerName: 'mock',
          providerProfileId: 'mock-profile',
          providerStatus: 'ready',
          status: 'ready',
          sampleCount: 1,
        },
      })
    ).id;
  });

  async function processingRow(): Promise<string> {
    const row = await prisma.speechGeneration.create({
      data: {
        userId,
        voiceProfileId,
        voiceProfileName: 'Split voice',
        text: 'Hello from the generation node.',
        textLength: 31,
        language: 'en-US',
        speed: 1,
        stability: 0.5,
        outputFormat: 'wav',
        storageKey: '',
        sizeBytes: 0,
        durationSeconds: 0,
        providerName: 'scripted',
        disclosureIncluded: true,
        status: 'processing',
        kind: 'final',
      },
    });
    return row.id;
  }

  it('completes the row from a successful outcome', async () => {
    const id = await processingRow();
    await settleGenerationJob(id, {
      ok: true,
      storageKey: `users/${userId}/generations/${randomUUID()}.wav`,
      format: 'wav',
      sizeBytes: 15,
      durationSeconds: 2.345,
      synthesisSeconds: 0.5,
      disclosureApplied: true,
      registration: null,
    });
    const row = await prisma.speechGeneration.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: 'complete', sizeBytes: 15, durationSeconds: 2.35, disclosureIncluded: true, error: null });
  });

  it('fails the row with the outcome message, and saves a registration made before the failure', async () => {
    const id = await processingRow();
    await settleGenerationJob(id, {
      ok: false,
      code: 'DISCLOSURE_UNAVAILABLE',
      message: 'The audible AI disclosure could not be added.',
      registration: { engine: 'scripted', providerProfileId: 'engine-voice-9' },
    });
    const row = await prisma.speechGeneration.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: 'failed', error: 'The audible AI disclosure could not be added.', storageKey: '' });
    const profile = await prisma.voiceProfile.findUniqueOrThrow({ where: { id: voiceProfileId } });
    expect(JSON.parse(profile.providerData ?? '{}').scripted.providerProfileId).toBe('engine-voice-9');
    // The legacy default-engine fields are untouched.
    expect(profile.providerProfileId).toBe('mock-profile');
  });

  it('never resurrects a deleted row', async () => {
    const id = await processingRow();
    await prisma.speechGeneration.update({ where: { id }, data: { deletedAt: new Date() } });
    await settleGenerationJob(id, {
      ok: true,
      storageKey: `users/${userId}/generations/${randomUUID()}.wav`,
      format: 'wav',
      sizeBytes: 15,
      durationSeconds: 1,
      synthesisSeconds: 0.1,
      disclosureApplied: true,
      registration: null,
    });
    expect((await prisma.speechGeneration.findUniqueOrThrow({ where: { id } })).status).toBe('processing');
  });
});
