import 'server-only';
import { prisma } from '../db';
import { ApiError } from '../errors';
import { getProvider } from '../providers';
import { getStorage } from '../storage';
import { hashPassword, verifyPassword } from '../auth';
import { audit } from '../audit';

export async function updateAccount(
  userId: string,
  input: { name?: string; email?: string },
  req?: Request
) {
  const data: { name?: string; email?: string } = {};
  if (input.name) data.name = input.name.trim();
  if (input.email) {
    const email = input.email.trim().toLowerCase();
    const clash = await prisma.user.findUnique({ where: { email } });
    if (clash && clash.id !== userId) {
      throw new ApiError(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
    }
    data.email = email;
  }
  if (Object.keys(data).length === 0) return prisma.user.findUnique({ where: { id: userId } });

  const updated = await prisma.user.update({ where: { id: userId }, data });
  await audit({ userId, action: 'account.update', resourceType: 'user', resourceId: userId, req });
  return updated;
}

export async function changePassword(userId: string, currentPassword: string, newPassword: string, req?: Request) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new ApiError(404, 'NOT_FOUND', 'User not found.');
  const valid = await verifyPassword(currentPassword, user.passwordHash);
  if (!valid) throw new ApiError(400, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect.');

  const hash = await hashPassword(newPassword);
  await prisma.user.update({ where: { id: userId }, data: { passwordHash: hash } });
  await audit({ userId, action: 'account.password_change', resourceType: 'user', resourceId: userId, req });
}

/** Delete all voice data (samples, profiles, consent, generations) for a user. */
export async function deleteAllVoiceData(userId: string, req?: Request) {
  const storage = getStorage();

  const profiles = await prisma.voiceProfile.findMany({ where: { userId } });
  for (const profile of profiles) {
    if (profile.providerProfileId) {
      try {
        await getProvider().deleteVoiceProfile(profile.providerProfileId);
      } catch {
        // best-effort
      }
    }
  }

  const sampleKeys = await prisma.voiceSample.findMany({ where: { voiceProfileId: { in: profiles.map((p) => p.id) } } });
  for (const s of sampleKeys) {
    await storage.delete(s.storageKey).catch(() => undefined);
    if (s.normalizedStorageKey) await storage.delete(s.normalizedStorageKey).catch(() => undefined);
  }

  const generationKeys = await prisma.speechGeneration.findMany({ where: { userId } });
  for (const g of generationKeys) {
    if (g.storageKey) await storage.delete(g.storageKey).catch(() => undefined);
  }

  // Remove rows (FK cascades take care of samples, consent, generations, usage).
  await prisma.voiceProfile.deleteMany({ where: { userId } });
  await prisma.usageRecord.deleteMany({ where: { userId } });

  await audit({
    userId,
    action: 'account.voice_data_deleted',
    resourceType: 'user',
    resourceId: userId,
    req,
    metadata: { profiles: profiles.length, samples: sampleKeys.length, generations: generationKeys.length },
  });
}

/** Permanently delete the account and all associated data. */
export async function deleteAccount(userId: string, req?: Request) {
  await audit({ userId, action: 'account.delete', resourceType: 'user', resourceId: userId, req });
  await deleteAllVoiceData(userId, req);
  await prisma.user.delete({ where: { id: userId } });
}

export async function listConsentRecords(userId: string) {
  return prisma.consentRecord.findMany({
    where: { userId },
    include: { profile: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'desc' },
  });
}
