import { handle, json, enforceRateLimit } from '@/lib/api';
import { getProvider } from '@/lib/providers';
import { getClientIp } from '@/lib/request';
import { ApiError } from '@/lib/errors';
import type { ProviderHealth } from '@/lib/providers/types';
import type { VoiceProvider } from '@/lib/providers/types';

export const runtime = 'nodejs';

/**
 * Public liveness check for the configured voice provider.
 *
 * Local providers (selfhosted / pocket) probe their server's /health endpoint
 * with a short timeout; hosted providers and the mock report "assumed up".
 * The studio polls this (every ~20s) to show whether generation will work
 * right now. No secrets are exposed — only the provider id, display name,
 * and whether its local server is reachable.
 */
export async function GET(req: Request) {
  return handle(async () => {
    // Public endpoint that performs an outbound probe — a light per-IP cap
    // keeps it from becoming a hammer vector (the studio only needs ~3/min).
    await enforceRateLimit('provider:health', getClientIp(req), 60, 60 * 1000);

    // A misconfigured provider must not 500 the public endpoint; degrade the
    // same way /api/config does.
    let provider: VoiceProvider | null = null;
    let displayName = 'Unconfigured provider';
    try {
      provider = getProvider();
      displayName = provider.displayName;
    } catch (err) {
      if (err instanceof ApiError) displayName = err.message;
    }

    const local = provider?.id === 'selfhosted' || provider?.id === 'pocket';
    let health: ProviderHealth = { ok: true, detail: 'This provider has no live health check.' };
    if (provider?.health) {
      health = await provider.health().catch<ProviderHealth>(() => ({
        ok: false,
        detail: 'Health check failed.',
      }));
    }
    return json({
      provider: provider?.id ?? 'unknown',
      displayName,
      local,
      ok: health.ok,
      detail: health.detail,
    });
  });
}
