import { handle, json } from '@/lib/api';
import { env } from '@/lib/env';
import { getProvider, listAvailableEngines } from '@/lib/providers';
import { ApiError } from '@/lib/errors';
import { LANGUAGES, AI_DISCLOSURE_TEXT } from '@/lib/constants';
import { RELEASE } from '@/lib/release';
import { isHostedRuntime } from '@/lib/runtime';

export const runtime = 'nodejs';

/** Public, non-sensitive configuration used by the UI to set limits/labels. */
export async function GET() {
  return handle(async () => {
    let providerDisplayName = 'Unconfigured provider';
    try {
      providerDisplayName = getProvider().displayName;
    } catch (err) {
      // Misconfigured providers (e.g. elevenlabs without a key) must not break
      // the public config endpoint.
      if (err instanceof ApiError) providerDisplayName = err.message;
    }

    // List all available TTS engines for the UI selector.
    const engines = listAvailableEngines();

    return json({
      config: {
        // Release identity (version/build date/commit) — visible in the
        // Settings About card and surfaced by release verification. Static,
        // public, non-sensitive metadata.
        release: RELEASE,
        // M19b — the UI hides node-only features (courses, QA, diagnostics,
        // audio editing) on the hosted site.
        hosted: isHostedRuntime(),
        provider: env.VOICE_PROVIDER,
        providerDisplayName,
        engines,
        languages: LANGUAGES,
        limits: {
          minSampleSeconds: env.VOCLONE_MIN_SAMPLE_SECONDS,
          maxSampleSeconds: env.VOCLONE_MAX_SAMPLE_SECONDS,
          maxSamplesPerProfile: env.VOCLONE_MAX_SAMPLES_PER_PROFILE,
          maxSampleBytes: env.VOCLONE_MAX_SAMPLE_BYTES,
          minTextLength: env.VOCLONE_MIN_TEXT_LENGTH,
          maxTextLength: env.VOCLONE_MAX_TEXT_LENGTH,
          generationsPerHour: env.VOCLONE_GENERATIONS_PER_HOUR,
          monthlyGenerationLimit: env.VOCLONE_MONTHLY_GENERATION_LIMIT,
        },
        disclosureText: AI_DISCLOSURE_TEXT,
        audibleDisclosureDefault: env.VOCLONE_REQUIRE_AUDIBLE_DISCLOSURE,
      },
    });
  });
}
