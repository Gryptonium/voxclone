// Self-contained seed — intentionally does NOT import from src/ so it runs
// under plain Node (tsx) without the Next.js bundling context.
//
//   npm run db:push        (or: prisma db push --schema prisma/schema.sqlite.prisma)
//   npm run db:seed
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

process.env.DATABASE_URL ??= 'file:./dev.db';

const prisma = new PrismaClient();
const STORAGE_ROOT = process.env.STORAGE_LOCAL_DIR || './storage';

// ---------------------------------------------------------------- minimal WAV
function synthesizeSampleWav(text: string, includeDisclosure = false): { buffer: Buffer; durationSeconds: number } {
  const sampleRate = 22050;
  const frames: number[] = [];
  const pushTone = (freq: number, seconds: number, volume: number) => {
    const n = Math.max(1, Math.round(seconds * sampleRate));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      frames.push(Math.sin(2 * Math.PI * freq * (i / sampleRate)) * volume * Math.max(0, Math.min(1, t * 4, (1 - t) * 4)));
    }
  };
  const pushSilence = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds * sampleRate); i++) frames.push(0);
  };
  const hash = (s: string) => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  };
  if (includeDisclosure) {
    pushTone(660, 0.16, 0.35);
    pushSilence(0.05);
    pushTone(880, 0.22, 0.35);
    pushSilence(0.12);
  }
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const base = 110 + (hash(word) % 70);
    const n = Math.max(1, Math.round(word.length * 0.09 * sampleRate));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const wob = Math.sin(2 * Math.PI * base * (1 + 0.06 * Math.sin(2 * Math.PI * 5 * t)) * (i / sampleRate));
      frames.push(wob * Math.max(0, Math.min(1, t * 4, (1 - t) * 4)) * 0.5);
    }
    pushSilence(0.055);
  }
  const pcm = Buffer.alloc(frames.length * 2);
  for (let i = 0; i < frames.length; i++) {
    const v = Math.max(-1, Math.min(1, frames[i] ?? 0));
    pcm.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const dataSize = pcm.length;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(dataSize, 40);
  return { buffer: Buffer.concat([header, pcm]), durationSeconds: frames.length / sampleRate };
}

async function putFile(key: string, body: Buffer): Promise<string> {
  const full = join(STORAGE_ROOT, ...key.split('/'));
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, body);
  return key;
}

// ------------------------------------------------------------------- seed
async function seed(): Promise<void> {
  const email = 'demo@voxclone.dev';
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log('Seed: demo user already exists — skipping.');
    return;
  }

  const passwordHash = await bcrypt.hash('demo-password-123', 12);
  const user = await prisma.user.create({ data: { email, name: 'Demo User', passwordHash } });

  const profile = await prisma.voiceProfile.create({
    data: {
      userId: user.id,
      name: 'Demo narration voice',
      speakerName: 'Demo User',
      description: 'Seed profile for local development. Consent type: SELF.',
      providerName: 'mock',
      providerProfileId: `mock-seed-${randomUUID()}`,
      providerStatus: 'pending',
      status: 'pending',
    },
  });

  for (let i = 1; i <= 3; i++) {
    const { buffer, durationSeconds } = synthesizeSampleWav(
      `This is voice sample number ${i}. Spoken clearly in a quiet room for the demo profile.`
    );
    const key = await putFile(`users/${user.id}/voices/${profile.id}/samples/${randomUUID()}.wav`, buffer);
    await prisma.voiceSample.create({
      data: {
        voiceProfileId: profile.id,
        originalFilename: `sample-${i}.wav`,
        mimeType: 'audio/wav',
        format: 'wav',
        storageKey: key,
        sizeBytes: buffer.length,
        durationSeconds,
        sampleRate: 22050,
        channels: 1,
        sha256: createHash('sha256').update(buffer).digest('hex'),
      },
    });
  }

  await prisma.voiceProfile.update({
    where: { id: profile.id },
    data: { providerStatus: 'ready', status: 'ready', sampleCount: 3, consentConfirmedAt: new Date(), authorizationType: 'SELF' },
  });

  await prisma.consentRecord.create({
    data: {
      voiceProfileId: profile.id,
      userId: user.id,
      speakerName: 'Demo User',
      authorizationType: 'SELF',
      declaration: 'I am the speaker. This is seed data for local development.',
    },
  });

  const texts = [
    'Welcome to VoxClone Studio. This voice was generated with consent and is labeled as AI-created.',
    'The weather today is perfect for recording a voice sample in a quiet room.',
  ];
  for (const text of texts) {
    const { buffer, durationSeconds } = synthesizeSampleWav(text, true);
    const key = await putFile(`users/${user.id}/generations/${randomUUID()}.wav`, buffer);
    await prisma.speechGeneration.create({
      data: {
        userId: user.id,
        voiceProfileId: profile.id,
        voiceProfileName: profile.name,
        text,
        textLength: text.length,
        language: 'en-US',
        speed: 1,
        stability: 0.5,
        outputFormat: 'wav',
        storageKey: key,
        sizeBytes: buffer.length,
        durationSeconds,
        providerName: 'mock',
        disclosureIncluded: true,
        status: 'complete',
      },
    });
  }

  console.log('Seed complete.');
  console.log('  Demo login:      demo@voxclone.dev / demo-password-123');
  console.log('  Voice profile:   "Demo narration voice" (ready, consented)');
  console.log(`  Sample audio in: ${join(STORAGE_ROOT, 'users')}`);
}

seed()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
