import 'server-only';
import { env } from '../env';
import { ApiError } from '../errors';
import { isHostedRuntime } from '../runtime';
import type { VoiceProvider } from './types';
import { MockVoiceProvider } from './mock';
import { ElevenLabsVoiceProvider, SelfHostedVoiceProvider } from './hosted';
import { PocketTTSVoiceProvider } from './pocket';

// --- Provider registry ---
// Default provider instance (from VOICE_PROVIDER env var).
let defaultInstance: VoiceProvider | null = null;
// Cache for each provider type to eliminate duplicate instances.
const providerCache = new Map<string, VoiceProvider>();

/**
 * M19b: the hosted site fails closed on the mock provider. It is a development
 * stand-in, and VOICE_PROVIDER defaults to it, so a site with the variable
 * unset would otherwise hand users fake audio.
 */
function assertEngineAllowed(engine: string): void {
  if (engine === 'mock' && isHostedRuntime()) {
    throw new ApiError(
      500,
      'PROVIDER_MISCONFIGURED',
      'The mock voice provider cannot run on the hosted site. Set VOICE_PROVIDER to a real engine.'
    );
  }
}

/** Create a provider instance by engine id. */
function createProvider(engine: string): VoiceProvider {
  assertEngineAllowed(engine);
  const cached = providerCache.get(engine);
  if (cached) return cached;

  let provider: VoiceProvider;
  switch (engine) {
    case 'mock':
      provider = new MockVoiceProvider();
      break;
    case 'elevenlabs':
      if (!env.ELEVENLABS_API_KEY) {
        throw new ApiError(
          500,
          'PROVIDER_MISCONFIGURED',
          'VOICE_PROVIDER=elevenlabs requires ELEVENLABS_API_KEY to be set.'
        );
      }
      provider = new ElevenLabsVoiceProvider(env.ELEVENLABS_API_KEY, env.ELEVENLABS_MODEL_ID);
      break;
    case 'selfhosted':
      provider = new SelfHostedVoiceProvider(env.SELFHOSTED_BASE_URL, env.SELFHOSTED_API_KEY);
      break;
    case 'pocket':
      provider = new PocketTTSVoiceProvider(env.POCKET_BASE_URL, env.POCKET_API_KEY);
      break;
    default:
      throw new ApiError(500, 'PROVIDER_MISCONFIGURED', `Unknown TTS engine: ${engine}`);
  }
  providerCache.set(engine, provider);
  return provider;
}

/** Resolve the default configured voice provider (singleton). */
export function getProvider(): VoiceProvider {
  assertEngineAllowed(env.VOICE_PROVIDER);
  if (defaultInstance) return defaultInstance;
  defaultInstance = createProvider(env.VOICE_PROVIDER);
  return defaultInstance;
}

/**
 * Resolve a specific TTS engine by name.
 * When engine is null/undefined, returns the default provider.
 *
 * Pocket TTS is the application's sole voice engine (v1.2.0 consolidation):
 * 'chatterbox' and 'obi' have no registered provider and throw
 * PROVIDER_MISCONFIGURED, so no code path can instantiate them.
 */
export function getProviderForEngine(engine?: string | null): VoiceProvider {
  if (!engine || engine === env.VOICE_PROVIDER) {
    return getProvider();
  }
  return createProvider(engine);
}

/**
 * List all available TTS engines with their product positioning.
 * Pocket TTS is the sole supported voice engine; legacy engines
 * ('chatterbox', 'obi') were removed from the runtime in v1.2.0 and are
 * intentionally absent from this list.
 */
export function listAvailableEngines(): Array<{
  id: string;
  displayName: string;
  available: boolean;
  tagline: string;
  category: 'fast' | 'studio';
}> {
  const engines: Array<{
    id: string;
    displayName: string;
    available: boolean;
    tagline: string;
    category: 'fast' | 'studio';
  }> = [
    {
      id: 'pocket',
      displayName: 'Pocket TTS',
      tagline: 'Local • CPU — fast voice cloning and narration, no external services',
      category: 'fast',
      available: true,
    },
  ];

  // Check availability by trying to create the provider (catches misconfig).
  for (const engine of engines) {
    try {
      createProvider(engine.id);
    } catch {
      engine.available = false;
    }
  }

  return engines;
}
