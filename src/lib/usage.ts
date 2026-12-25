import 'server-only';
import { prisma } from './db';
import { env } from './env';
import { ApiError } from './errors';
import { userIsAdmin } from './auth';

export function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7); // YYYY-MM
}

export async function getUsageRecord(userId: string): Promise<{
  period: string;
  generations: number;
  audioSeconds: number;
  storageBytes: number;
  monthlyGenerationLimit: number;
  storageQuotaBytes: number;
}> {
  const record = await prisma.usageRecord.findUnique({
    where: { userId_period: { userId, period: currentPeriod() } },
  });
  return {
    period: currentPeriod(),
    generations: record?.generations ?? 0,
    audioSeconds: record?.audioSeconds ?? 0,
    storageBytes: record?.storageBytes ?? 0,
    monthlyGenerationLimit: env.VOCLONE_MONTHLY_GENERATION_LIMIT,
    storageQuotaBytes: env.VOCLONE_STORAGE_QUOTA_BYTES,
  };
}

export async function trackGeneration(userId: string, audioSeconds: number, bytes: number): Promise<void> {
  await prisma.usageRecord.upsert({
    where: { userId_period: { userId, period: currentPeriod() } },
    create: { userId, period: currentPeriod(), generations: 1, audioSeconds, storageBytes: bytes },
    update: {
      generations: { increment: 1 },
      audioSeconds: { increment: audioSeconds },
      storageBytes: { increment: bytes },
    },
  });
}

export async function addStorageUsage(userId: string, bytes: number): Promise<void> {
  await prisma.usageRecord.upsert({
    where: { userId_period: { userId, period: currentPeriod() } },
    create: { userId, period: currentPeriod(), generations: 0, audioSeconds: 0, storageBytes: bytes },
    update: { storageBytes: { increment: bytes } },
  });
}

export async function removeStorageUsage(userId: string, bytes: number): Promise<void> {
  if (bytes <= 0) return;
  const record = await prisma.usageRecord.findUnique({
    where: { userId_period: { userId, period: currentPeriod() } },
  });
  const current = record?.storageBytes ?? 0;
  const next = Math.max(0, current - bytes);
  if (next === current) return;
  if (record) {
    await prisma.usageRecord.update({
      where: { userId_period: { userId, period: currentPeriod() } },
      data: { storageBytes: next },
    });
  }
}

/** Enforce the per-user storage quota (checked before uploads). */
export async function assertStorageQuota(userId: string, additionalBytes: number): Promise<void> {
  // Administrators have no storage quota.
  if (await userIsAdmin(userId)) return;
  const usage = await getUsageRecord(userId);
  if (usage.storageBytes + additionalBytes > env.VOCLONE_STORAGE_QUOTA_BYTES) {
    throw new ApiError(
      403,
      'STORAGE_QUOTA_EXCEEDED',
      'You have reached your storage quota. Delete unused samples or generations to free space.'
    );
  }
}
