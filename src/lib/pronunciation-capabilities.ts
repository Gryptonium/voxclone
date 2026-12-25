/**
 * Model pronunciation-capability inspection (client-safe).
 *
 * Before sending any phonetic data to a TTS engine, the pipeline asks which
 * pronunciation formats the installed model actually accepts. If a model
 * supports IPA/phoneme input or SSML phoneme tags, the lookup output is
 * converted to that exact format; otherwise raw IPA must NEVER be sent as
 * ordinary text — a pronunciation-friendly approximation is used instead.
 *
 * Providers:
 *   - Legacy F5-TTS (removed engine): NO phoneme or SSML channel.
 *     It synthesized from raw text characters, so the only correct input was a
 *     pronunciation-friendly spelling. mode: 'approximation'.
 *   - Mock provider: same — it synthesizes from text deterministically.
 *   - Hosted providers (ElevenLabs-style REST): no IPA/phoneme input channel
 *     in this app's adapter; approximation remains the correct format.
 *
 * The default is deliberately the SAFE mode: if a provider's capabilities are
 * unknown, fall back to approximation rather than sending raw IPA.
 */

export type PronunciationInputMode = 'ipa' | 'phonemes' | 'ssml' | 'approximation';

export interface PronunciationCapabilities {
  /** How pronunciation data must be expressed for this model. */
  mode: PronunciationInputMode;
  /** True when the model accepts SSML phoneme elements. */
  supportsSsml: boolean;
  /** True when the model accepts raw IPA or another phoneme alphabet. */
  supportsPhoneticInput: boolean;
  /** Human description for docs/UI. */
  label: string;
}

const APPROXIMATION: PronunciationCapabilities = {
  mode: 'approximation',
  supportsSsml: false,
  supportsPhoneticInput: false,
  label: 'Text-only model — uses pronunciation-friendly spellings (no IPA/SSML channel).',
};

/** Capabilities per provider id (see src/lib/providers). 'f5tts' is retained
 *  deliberately: historical profile/generation metadata still carries that id
 *  and must keep resolving to the safe approximation mode. Current engines
 *  (local engines) fall through to the same safe default. */
const CAPABILITIES: Record<string, PronunciationCapabilities> = {
  f5tts: APPROXIMATION,
  mock: APPROXIMATION,
  // Hosted adapters in this app do not expose an IPA/phoneme or SSML channel.
  elevenlabs: APPROXIMATION,
  xtts: APPROXIMATION,
  selfhosted: APPROXIMATION,
  hosted: APPROXIMATION,
};

/**
 * Return the pronunciation capabilities for a provider id. Unknown providers
 * (and the empty default) fall back to the safe approximation mode.
 */
export function getPronunciationCapabilities(providerId: string): PronunciationCapabilities {
  return CAPABILITIES[providerId] ?? APPROXIMATION;
}

/**
 * Convert a lookup result into the format the model accepts. In approximation
 * mode the TTS-friendly spelling is used as-is; for phonetic/SSML-capable
 * models (future providers) the IPA is wrapped/emitted per the capability.
 * Returns null when no usable form exists for the model's mode.
 */
export function toTtsPronunciation(input: {
  ipa?: string | null;
  ttsText: string;
}, capabilities: PronunciationCapabilities): string | null {
  switch (capabilities.mode) {
    case 'ipa':
      return input.ipa || input.ttsText;
    case 'phonemes':
      return input.ipa || input.ttsText;
    case 'ssml':
      return input.ipa ? `<phoneme alphabet="ipa" ph="${escapeSsml(input.ipa.replace(/[\/\\]/g, ''))}">${escapeSsml(input.ttsText)}</phoneme>` : input.ttsText;
    case 'approximation':
    default:
      return input.ttsText;
  }
}

function escapeSsml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
