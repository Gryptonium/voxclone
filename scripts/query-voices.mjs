import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient({
  datasources: { db: { url: 'file:../prisma/dev.db' } }
});

try {
  const profiles = await prisma.voiceProfile.findMany({
    where: { deletedAt: null },
    select: {
      id: true, name: true, speakerName: true, status: true,
      providerProfileId: true, providerName: true, providerStatus: true, sampleCount: true,
    },
  });
  console.log(JSON.stringify(profiles, null, 2));
  for (const p of profiles) {
    const samples = await prisma.voiceSample.findMany({
      where: { voiceProfileId: p.id, deletedAt: null },
      select: { id: true, status: true, format: true, durationSeconds: true, storageKey: true, normalizedStorageKey: true },
    });
    console.log(`\nSamples for ${p.name}:`, JSON.stringify(samples, null, 2));
  }
} finally {
  await prisma.$disconnect();
}
