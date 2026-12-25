import 'server-only';
import { prisma } from '../db';
import { ApiError } from '../errors';

/**
 * Per-user pronunciation overrides — a word → pronunciation-friendly spelling
 * map applied at synthesis time (see src/lib/pronunciation-loader.ts). Keys
 * are stored lowercase (matching is case-insensitive); the original text in
 * the UI and history is never altered.
 */

export async function listPronunciationOverrides(userId: string) {
  return prisma.pronunciationOverride.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
  });
}

/** Create or update an override for this user (deduped on lowercase word). */
export async function upsertPronunciationOverride(userId: string, word: string, replacement: string) {
  return prisma.pronunciationOverride.upsert({
    where: { userId_word: { userId, word } },
    update: { replacement },
    create: { userId, word, replacement },
  });
}

/** Delete an override, but only if it belongs to this user. */
export async function deletePronunciationOverride(userId: string, id: string) {
  const result = await prisma.pronunciationOverride.deleteMany({
    where: { id, userId },
  });
  if (result.count === 0) {
    throw new ApiError(404, 'NOT_FOUND', 'Pronunciation override not found.');
  }
}
