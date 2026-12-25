/**
 * Delivery-instruction resolution (client-safe, no server-only imports).
 *
 * The voice engine (Pocket TTS) supports:
 *   speed          → post-processing tempo intent ( Pocket synthesizes at its
 *                    natural rate; the capability map drops unsupported values)
 *   pitch          → post-processing pitch shift
 *   pauses         → post-processing silence at sentence boundaries
 *   loudness       → post-processing target level
 *
 * Anything that cannot be mapped is reported in `unmatched`.
 */

export const DELIVERY_STYLES = [
  'professional',
  'calm',
  'energetic',
  'educational',
  'documentary',
  'conversational',
  'authoritative',
] as const;
export type DeliveryStyle = (typeof DELIVERY_STYLES)[number];

export const DELIVERY_STYLE_LABELS: Record<DeliveryStyle, string> = {
  professional: 'Professional',
  calm: 'Calm',
  energetic: 'Energetic',
  educational: 'Educational',
  documentary: 'Documentary',
  conversational: 'Conversational',
  authoritative: 'Authoritative',
};

// --- TTS Engine types ---
// Pocket TTS is the sole voice engine (v1.2.0 consolidation).
export type TTSEngine = 'pocket';
export const TTS_ENGINES: TTSEngine[] = ['pocket'];
export const TTS_ENGINE_LABELS: Record<TTSEngine, string> = {
  pocket: 'Pocket TTS',
};

export const PAUSE_PROFILES = ['none', 'short', 'natural', 'long'] as const;
export type PauseProfile = (typeof PAUSE_PROFILES)[number];

export const PAUSE_PROFILE_LABELS: Record<PauseProfile, string> = {
  none: 'None',
  short: 'Short',
  natural: 'Natural',
  long: 'Long',
};

export interface ResolvedDelivery {
  style?: DeliveryStyle;
  speed?: number;
  cfgStrength?: number;
  targetRms?: number;
  pauseProfile?: PauseProfile;
  removeSilence?: boolean;
  pitchSemitones?: number;
  // --- Legacy engine controls (kept for historical data compatibility) ---
  /** Expressiveness/exaggeration (0-1). Historic Chatterbox-era field; no
   *  engine in the current runtime consumes it. */
  exaggeration?: number;
  /** CFG/guidance weight (0-1). Historic Chatterbox-era field; no engine in
   *  the current runtime consumes it. */
  cfgWeight?: number;
  /** Which TTS engine these settings are for. */
  engine?: TTSEngine;
  /** Keywords that mapped onto a supported control. */
  matched: string[];
  /** Phrases that could not be honored by the current engine. */
  unmatched: string[];
  /** Which resolver produced these settings. */
  source: 'keyword' | 'ollama';
}

const LOWER = (s: string) => s.toLowerCase();

/** True when the instructions ask for pronunciation/acronym handling. Text-only
 *  engines have no per-word pronunciation control, so the resolver reports it as
 *  unsupported and the studio shows a phonetic-spelling tip. */
export function mentionsPronunciation(raw: string): boolean {
  return /pronounc|articulat|syllable|acronym|abbreviation|phonetic/i.test(raw);
}

/**
 * Keyword resolver — Mode 1. Works entirely offline with no external AI.
 * Deterministic, documented mappings; explicit UI controls always override
 * anything resolved here.
 */
export function resolveDeliveryInstructions(raw: string): ResolvedDelivery {
  const text = ` ${LOWER(raw.trim()).replace(/\s+/g, ' ')} `;
  const resolved: ResolvedDelivery = { matched: [], unmatched: [], source: 'keyword' };

  // Convenience for callers that know the resolver used (see /api/delivery/resolve).

  if (!raw.trim()) return resolved;

  // --- Style (the style whose keyword appears EARLIEST in the text wins, so
  // "calm and professional" resolves to calm) ---
  const STYLE_WORDS: Record<DeliveryStyle, string[]> = {
    professional: ['professional', 'professionally'],
    calm: ['calm', 'calmly', 'soothing'],
    energetic: ['energetic', 'energetically', 'lively'],
    educational: ['educational', 'instructional'],
    documentary: ['documentary', 'narration', 'narrator'],
    conversational: ['conversational', 'conversationally', 'casual'],
    authoritative: ['authoritative', 'authoritatively', 'commanding'],
  };
  let bestStyle: DeliveryStyle | null = null;
  let bestPos = Number.POSITIVE_INFINITY;
  for (const styleName of DELIVERY_STYLES) {
    for (const word of STYLE_WORDS[styleName]) {
      const pos = text.indexOf(` ${word} `);
      if (pos !== -1 && pos < bestPos) {
        bestPos = pos;
        bestStyle = styleName;
      }
    }
  }
  if (bestStyle) {
    resolved.style = bestStyle;
    resolved.matched.push(`style: ${DELIVERY_STYLE_LABELS[bestStyle]}`);
  }
  // Common phrasings that name a style without the keyword forms above.
  if (!resolved.style) {
    if (/\binstructor\b|\bteacher\b|\blectur/.test(text)) {
      resolved.style = 'professional';
      resolved.matched.push('style: Professional');
    } else if (/\bnarrat/.test(text)) {
      resolved.style = 'documentary';
      resolved.matched.push('style: Documentary');
    }
  }

  // --- Pace → native speed ---
  if (/very\s+slow/.test(text) || /extremely\s+slow/.test(text)) resolved.speed = 0.7;
  else if (/slightly\s+slow/.test(text) || /a\s+little\s+slow/.test(text)) resolved.speed = 0.92;
  else if (/\bslow/.test(text) || /\bmeasured\b/.test(text)) resolved.speed = 0.85;
  // Deliberate-care phrasings: the speaker is asked to not rush or to favor
  // accurate pronunciation over speed — a gentle slowdown, never as strong as
  // an explicit "slow".
  else if (/without\s+rushing|prioriti[sz]e\s+(accurate\s+)?pronunciation\b.*\bover\s+speaking\s+speed/.test(text)) {
    resolved.speed = 0.95;
  } else if (/very\s+fast/.test(text) || /extremely\s+fast/.test(text)) resolved.speed = 1.3;
  else if (/slightly\s+fast/.test(text) || /a\s+little\s+fast/.test(text)) resolved.speed = 1.08;
  else if (/\bfast/.test(text) || /\bquick/.test(text) || /\bupbeat\b/.test(text)) resolved.speed = 1.2;
  if (resolved.speed !== undefined) {
    resolved.matched.push(`speed: ${resolved.speed.toFixed(2)}×`);
  }
  // Reset to a neutral pace only when the phrasing is explicitly about pace
  // — a bare "normally" (e.g. "normally spoken as a word") must not override
  // a deliberate slowdown.
  if (/\bnatural\s+pace\b|\bnormal\s+pace\b|\bnormal\s+speed\b|\bspeak\s+normally\b|\bspeaking\s+normally\b|\bpace\s+normally\b/.test(text)) {
    resolved.speed = 1.0;
    resolved.matched.push('speed: 1.00×');
  }

  // --- Guidance strength → cfg_strength ---
  if (/follow\s+the\s+reference\s+closely|follow\s+reference\s+closely|closely\s+follow/.test(text)) {
    resolved.cfgStrength = 4.0;
    resolved.matched.push('style fidelity: high (4.0)');
  } else if (
    /preserv\w*\s+(the\s+)?(characteristics?|qualities?|identity|voice)|characteristics\s+of\s+the\s+reference|keep\s+(the\s+)?(original\s+)?(speaker'?s\s+)?((vocal|voice)\s+)?(identity|characteristics)/.test(text)
  ) {
    // "Preserve the reference voice" — the core promise of zero-shot cloning
    // is identity preservation, so nudge guidance up so the clone's timbre
    // wins over the prior (the one guidance knob that affects it).
    resolved.cfgStrength = 4.0;
    resolved.matched.push('style fidelity: preserve reference (4.0)');
  } else if (/\bstrong\b/.test(text) && /style|guidance|fidelity|reference/.test(text)) {
    resolved.cfgStrength = 3.5;
    resolved.matched.push('style fidelity: strong (3.5)');
  } else if (/\bsubtle\b/.test(text) && /style|guidance|fidelity|reference/.test(text)) {
    resolved.cfgStrength = 1.5;
    resolved.matched.push('style fidelity: subtle (1.5)');
  }

  // --- Loudness → target_rms ---
  if (/\blouder\b|\bstronger\s+voice\b|\bproject\b/.test(text)) {
    resolved.targetRms = 0.12;
    resolved.matched.push('loudness: louder');
  } else if (/\bquieter\b|\bsofter\b|\bgentle\s+voice\b/.test(text)) {
    resolved.targetRms = 0.08;
    resolved.matched.push('loudness: quieter');
  }

  // --- Pauses → post-processing pause profile ---
  if (/long\s+pauses?/.test(text)) {
    resolved.pauseProfile = 'long';
    resolved.matched.push('pauses: long');
  } else if (/short\s+pauses?/.test(text)) {
    resolved.pauseProfile = 'short';
    resolved.matched.push('pauses: short');
  } else if (/natural\s+pauses?|pause\s+between\s+(concepts?|ideas?|sentences?)/.test(text)) {
    resolved.pauseProfile = 'natural';
    resolved.matched.push('pauses: natural');
  } else if (/\bno\s+pauses?\b|\btight\b|\bwithout\s+pauses?\b/.test(text)) {
    resolved.pauseProfile = 'none';
    resolved.matched.push('pauses: none');
  }

  // --- Pitch → post-processing pitch shift (duration preserved) ---
  if (/lower\s+pitch\b|\bdeeper\b|\bdarker\b|\bmore\s+gravel/.test(text)) {
    resolved.pitchSemitones = -2;
    resolved.matched.push('pitch: −2 semitones');
  } else if (/higher\s+pitch\b|\bbrighter\b|\blighter\b|\bhigher\s+pitched/.test(text)) {
    resolved.pitchSemitones = 2;
    resolved.matched.push('pitch: +2 semitones');
  }

  // --- Remove silence ---
  if (/\bno\s+silence\b|\bremove\s+silence\b|\btight\s+delivery\b/.test(text)) {
    resolved.removeSilence = true;
    resolved.matched.push('remove silence');
  }

  // --- Honest reporting of what text-only engines cannot do ---
  if (/\bemphas/i.test(text)) {
    resolved.unmatched.push(
      'emphasis: this engine has no emphasis control — consider wording the narration with stronger punctuation'
    );
  }
  if (/\bexpressiv|\bemotion|\bpassion|\bangry|\bexcit|sad|happy|fear|\bwhisper\b/.test(text)) {
    resolved.unmatched.push('emotion/expressiveness: not natively supported by this engine');
  }
  if (/\baccent\b/.test(text) && !resolved.style) {
    resolved.unmatched.push('accent: only changeable via a different reference recording');
  }
  if (mentionsPronunciation(raw)) {
    resolved.unmatched.push(
      'pronunciation: this engine has no per-word pronunciation control — write the intended pronunciation or phonetic spelling directly in the text, or add a pronunciation override in Settings'
    );
  }

  return resolved;
}

/**
 * Resolve delivery instructions for the voice engine. Kept as a named export
 * alongside the generic resolver so call sites state their intent explicitly;
 * currently identical to resolveDeliveryInstructions (the sole engine's
 * keyword mapping is the generic one).
 */
export function resolveDeliveryInstructionsForEngine(raw: string): ResolvedDelivery {
  const text = ` ${LOWER(raw.trim()).replace(/\s+/g, ' ')} `;
  const resolved: ResolvedDelivery = { matched: [], unmatched: [], source: 'keyword', engine: 'pocket' };

  if (!raw.trim()) return resolved;

  // --- Pace -> speed ---
  if (/very\s+slow/.test(text) || /extremely\s+slow/.test(text)) resolved.speed = 0.7;
  else if (/slightly\s+slow/.test(text) || /a\s+little\s+slow/.test(text)) resolved.speed = 0.92;
  else if (/\bslow/.test(text) || /\bmeasured\b/.test(text)) resolved.speed = 0.85;
  else if (/very\s+fast/.test(text) || /extremely\s+fast/.test(text)) resolved.speed = 1.3;
  else if (/slightly\s+fast/.test(text) || /a\s+little\s+fast/.test(text)) resolved.speed = 1.08;
  else if (/\bfast/.test(text) || /\bquick/.test(text) || /\bupbeat\b/.test(text)) resolved.speed = 1.2;
  if (resolved.speed !== undefined) {
    resolved.matched.push(`speed: ${resolved.speed.toFixed(2)}×`);
  }
  if (/\bnatural\s+pace\b|\bnormal\s+pace\b|\bnormal\s+speed\b/.test(text)) {
    resolved.speed = 1.0;
    resolved.matched.push('speed: 1.00×');
  }

  // --- Expressiveness -> exaggeration (0-1) ---
  // Expressiveness resolution is preserved from the legacy resolver; no current
  // engine consumes exaggeration (reported as unmatched by the generic map).
  if (/very\s+expressive|highly\s+expressive|very\s+animated/.test(text)) {
    resolved.exaggeration = 0.8;
    resolved.matched.push('expressiveness: high (0.8)');
  } else if (/expressive|animated|lively|passionate/.test(text)) {
    resolved.exaggeration = 0.65;
    resolved.matched.push('expressiveness: medium-high (0.65)');
  } else if (/\bcalm\b|\brelaxed\b|\bmeasured\b|\bsteady\b/.test(text)) {
    resolved.exaggeration = 0.35;
    resolved.matched.push('expressiveness: low (0.35)');
  } else if (/very\s+calm|very\s+relaxed|very\s+steady/.test(text)) {
    resolved.exaggeration = 0.2;
    resolved.matched.push('expressiveness: very low (0.2)');
  } else if (/subtle\s+express/.test(text)) {
    resolved.exaggeration = 0.3;
    resolved.matched.push('expressiveness: subtle (0.3)');
  }
  // Default: engine default (no current engine consumes this control)

  // --- Voice guidance -> cfg_weight (0-1) ---
  // Legacy guidance mapping retained for historical data compatibility.
  if (/follow\s+reference\s+closely|closely\s+follow|preserve\s+(the\s+)?(reference|voice)/.test(text)) {
    resolved.cfgWeight = 0.8;
    resolved.matched.push('voice guidance: high (0.8)');
  } else if (/\bstrong\b.*(?:guidance|reference|fidelity)/.test(text)) {
    resolved.cfgWeight = 0.7;
    resolved.matched.push('voice guidance: strong (0.7)');
  } else if (/\bsubtle\b.*(?:guidance|reference|fidelity)/.test(text)) {
    resolved.cfgWeight = 0.3;
    resolved.matched.push('voice guidance: subtle (0.3)');
  } else if (/\blow\s+guidance\b|\brelaxed\s+reference\b/.test(text)) {
    resolved.cfgWeight = 0.2;
    resolved.matched.push('voice guidance: low (0.2)');
  }
  // Default: engine default (no current engine consumes this control)

  // --- Loudness -> post-processing (the engine has no native loudness control) ---
  if (/\blouder\b|\bstronger\s+voice\b|\bproject\b/.test(text)) {
    resolved.targetRms = 0.12;
    resolved.matched.push('loudness: louder (post-processing)');
  } else if (/\bquieter\b|\bsofter\b|\bgentle\s+voice\b/.test(text)) {
    resolved.targetRms = 0.08;
    resolved.matched.push('loudness: quieter (post-processing)');
  }

  // --- Pauses -> post-processing ---
  if (/long\s+pauses?/.test(text)) {
    resolved.pauseProfile = 'long';
    resolved.matched.push('pauses: long (post-processing)');
  } else if (/short\s+pauses?/.test(text)) {
    resolved.pauseProfile = 'short';
    resolved.matched.push('pauses: short (post-processing)');
  } else if (/natural\s+pauses?/.test(text)) {
    resolved.pauseProfile = 'natural';
    resolved.matched.push('pauses: natural (post-processing)');
  }

  // --- Pitch -> post-processing ---
  if (/lower\s+pitch\b|\bdeeper\b|\bdarker\b/.test(text)) {
    resolved.pitchSemitones = -2;
    resolved.matched.push('pitch: −2 semitones (post-processing)');
  } else if (/higher\s+pitch\b|\bbrighter\b|\blighter\b/.test(text)) {
    resolved.pitchSemitones = 2;
    resolved.matched.push('pitch: +2 semitones (post-processing)');
  }

  // --- Remove silence ---
  if (/\bno\s+silence\b|\bremove\s+silence\b|\btight\s+delivery\b/.test(text)) {
    resolved.removeSilence = true;
    resolved.matched.push('remove silence (post-processing)');
  }

  // --- Honest reporting ---
  // Expressiveness has no engine-native control in the current runtime.
  // But some controls are still not natively supported.
  if (/\baccent\b/.test(text) && !resolved.style) {
    resolved.unmatched.push('accent: only changeable via a different reference recording');
  }
  if (mentionsPronunciation(raw)) {
    resolved.unmatched.push(
      'pronunciation: the engine has no per-word pronunciation control — write phonetic spelling directly in the text'
    );
  }
  if (/\bemphasis\b|\bemphasize\b/.test(text)) {
    resolved.unmatched.push('emphasis: the engine has no emphasis control — consider stronger punctuation');
  }

  return resolved;
}
