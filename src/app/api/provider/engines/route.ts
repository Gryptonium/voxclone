import { handle, json, enforceRateLimit } from '@/lib/api';
import { getClientIp } from '@/lib/request';
import { getProviderForEngine, listAvailableEngines } from '@/lib/providers';
import { formControlsForEngine } from '@/lib/providers/capabilities';
import type { ProviderHealth } from '@/lib/providers/types';

export const runtime = 'nodejs';

/**
 * Per-engine liveness for the multi-engine UI. Reports each selectable TTS
 * engine independently so one engine being down never hides the other:
 *
 *   { engines: [ { id, displayName, tagline, category, ok, detail,
 *                  controls: EngineFormControls } ] }
 *
 * `controls` carries the capability→form-visibility map so the Studio form
 * can hide generation controls the selected engine does not support.
 *
 * Probes run in parallel with short timeouts; a probe never throws.
 */
export async function GET(req: Request) {
  return handle(async () => {
    await enforceRateLimit('provider:health', getClientIp(req), 60, 60 * 1000);

    const engines = listAvailableEngines();
    const results = await Promise.all(
      engines.map(async (engine) => {
        let health: ProviderHealth = { ok: true, detail: 'No live health check for this engine.' };
        try {
          const provider = getProviderForEngine(engine.id);
          if (provider.health) {
            health = await provider.health().catch<ProviderHealth>(() => ({
              ok: false,
              detail: 'Health check failed.',
            }));
          }
        } catch {
          health = { ok: false, detail: 'Engine is misconfigured.' };
        }
        return {
          id: engine.id,
          displayName: engine.displayName,
          tagline: engine.tagline,
          category: engine.category,
          ok: health.ok,
          detail: health.detail ?? null,
          controls: formControlsForEngine(engine.id),
        };
      }),
    );

    return json({ engines: results });
  });
}
