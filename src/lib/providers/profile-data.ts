import 'server-only';
import { z } from 'zod';
import { log } from '../errors';

/**
 * Per-engine provider data for voice profiles.
 *
 * A VoxClone voice can be registered with multiple engines (Pocket keeps its
 * own voice/embedding id per engine key). The legacy top-level
 * providerProfileId/providerName fields stay untouched — they keep pointing
 * at the engine the voice was originally created with, so existing behavior
 * is unchanged. New engines read/write the JSON `providerData` column:
 *
 *   { "pocket": { "providerProfileId": "pocket-00bd…", "providerName": "pocket" } }
 */

const engineEntrySchema = z.object({
  providerProfileId: z.string().min(1),
  providerName: z.string().min(1),
  updatedAt: z.string().optional(),
});

export const providerDataSchema = z.record(z.string(), engineEntrySchema);

export type EngineProviderEntry = z.infer<typeof engineEntrySchema>;
export type ProviderData = Record<string, EngineProviderEntry>;

export function parseProviderData(raw: string | null | undefined): ProviderData {
  if (!raw) return {};
  try {
    const parsed = providerDataSchema.parse(JSON.parse(raw));
    return parsed;
  } catch (err) {
    log('warn', 'voice profile: unreadable providerData — treating as empty', {
      error: err instanceof Error ? err.message.slice(0, 120) : 'parse error',
    });
    return {};
  }
}

export function serializeProviderData(data: ProviderData): string {
  return JSON.stringify(data);
}

/**
 * Resolve the providerProfileId to use for `engine`. Falls back to the
 * legacy top-level id when the profile was created with that same engine
 * (legacy rows have providerName === engine but nothing in providerData).
 */
export function resolveProviderProfileId(
  engine: string,
  legacyProviderName: string | null | undefined,
  legacyProviderProfileId: string | null | undefined,
  data: ProviderData,
): string | null {
  const entry = data[engine];
  if (entry) return entry.providerProfileId;
  if (legacyProviderName === engine && legacyProviderProfileId) return legacyProviderProfileId;
  return null;
}
