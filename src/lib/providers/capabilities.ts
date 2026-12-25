/**
 * Provider capability system — describes what each TTS engine can actually do
 * so the UI shows only relevant controls and the Director's semantic delivery
 * plan can be mapped onto the selected engine without failures.
 *
 * The Director produces provider-neutral delivery intentions. Adapters decide
 * how much of those intentions their engine can honor; anything unsupported is
 * safely ignored (optionally with informational metadata — never an error).
 *
 * This module is intentionally dependency-free (no 'server-only') so the
 * Studio client can import the same source of truth for form visibility.
 */

export interface ProviderCapabilities {
  /** Zero-shot cloning from reference audio. */
  voiceCloning: boolean;
  /** Real-time streaming output. */
  streaming: boolean;
  /** Native speed/rate control at synthesis time. */
  speedControl: boolean;
  /** Native expressive-intensity control (legacy Chatterbox exaggeration). */
  exaggeration: boolean;
  /** Native guidance/adherence control (legacy Chatterbox cfg_weight). */
  cfgWeight: boolean;
  /** Per-voice style reference library. */
  styleReferences: boolean;
  /** Reusable voice embeddings (fast re-conditioning). */
  voiceEmbeddings: boolean;
  /** Handles long inputs directly without VoxClone segmentation. */
  longForm: boolean;
  /** Deterministic seed for reproducible output. */
  seed: boolean;
  /** Post-processing pitch shift via FFmpeg (not engine-native). */
  pitchShift: boolean;
  /** Optimized for CPU-only machines (fast enough for previews). */
  cpuOptimized: boolean;
}

export const PROVIDER_CAPABILITIES: Record<string, ProviderCapabilities> = {
  pocket: {
    voiceCloning: true,
    streaming: true, // package supports it; server currently buffers
    speedControl: false,
    exaggeration: false,
    cfgWeight: false,
    styleReferences: false,
    voiceEmbeddings: true,
    longForm: true,
    seed: false,
    pitchShift: true,
    cpuOptimized: true,
  },
};

// Pocket TTS is the sole supported voice engine (v1.2.0 consolidation). The
// legacy 'chatterbox' and 'obi' capability entries were removed with their
// providers; unknown engine ids fall back to the conservative default below,
// so historical references can never resurrect removed engines.

/** Capabilities for an engine id; unknown engines get a conservative default. */
export function capabilitiesForEngine(engineId: string | null | undefined): ProviderCapabilities {
  if (engineId && PROVIDER_CAPABILITIES[engineId]) return PROVIDER_CAPABILITIES[engineId];
  // Unknown/local-provider default: assume the safest minimal set.
  return {
    voiceCloning: true,
    streaming: false,
    speedControl: false,
    exaggeration: false,
    cfgWeight: false,
    styleReferences: false,
    voiceEmbeddings: false,
    longForm: true,
    seed: false,
    pitchShift: true,
    cpuOptimized: false,
  };
}

/**
 * Map a Director delivery segment (semantic intentions) onto what a provider
 * can actually honor. Unsupported parameters are DROPPED, not failed; the
 * result records what was dropped so callers can show informational metadata.
 *
 * This is the single place where Director semantics become engine settings —
 * adding a new engine means adding its capabilities and (if needed) a small
 * mapping branch here, not touching the Director.
 */
export interface MappedDelivery {
  speed: number;
  exaggeration?: number;
  cfgWeight?: number;
  seed?: number;
  pitchSemitones?: number;
  /** Controls the Director requested but this engine cannot honor. */
  ignored: string[];
}

// ---------------------------------------------------------------------------
// Studio form visibility — which generation controls an engine supports
// ---------------------------------------------------------------------------

/**
 * Which Studio generation controls the selected engine honors. The form hides
 * (not disables) anything false — the milestone forbids showing unsupported
 * controls as though the engine supports them.
 */
export interface EngineFormControls {
  /** Speaking-speed slider (native rate control). */
  speed: boolean;
  /** Stability / expressiveness slider (F5-era legacy form control, unused by Pocket). */
  stability: boolean;
  /** Quality/NFE-diffusion-steps selector (F5-era legacy form control, unused by Pocket). */
  quality: boolean;
  /** Delivery Style selector (per-voice style reference library). */
  styleReferences: boolean;
  /** Pause Profile selector. */
  pauseProfile: boolean;
  /** Style Fidelity / Guidance Strength (legacy Chatterbox cfg_weight). */
  cfgStrength: boolean;
  /** Deterministic seed. */
  seed: boolean;
  /** Exact Duration (legacy fix_duration control; retained for form continuity). */
  fixDuration: boolean;
  /** Target Loudness (legacy target_rms control; retained for form continuity). */
  targetRms: boolean;
  /** Cross-Fade Duration (legacy cross-fade control; retained for form continuity). */
  crossFade: boolean;
  /** Sway sampling coefficient (legacy control; retained for form continuity). */
  swaySampling: boolean;
  /** ODE solver method (legacy control; retained for form continuity). */
  odeMethod: boolean;
  /** Remove leading/trailing silence post-processing. */
  removeSilence: boolean;
  /** Post-processing pitch shift (FFmpeg; both local engines). */
  pitch: boolean;
}

const ALL_CONTROLS: EngineFormControls = {
  speed: true,
  stability: true,
  quality: true,
  styleReferences: true,
  pauseProfile: true,
  cfgStrength: true,
  seed: true,
  fixDuration: true,
  targetRms: true,
  crossFade: true,
  swaySampling: true,
  odeMethod: true,
  removeSilence: true,
  pitch: true,
};

/**
 * Per-engine form control visibility.
 *
 * - Pocket TTS is the sole voice engine: it supports text/voice/format/
 *   disclosure natively plus FFmpeg pitch post-processing; every other
 *   control is hidden.
 * - Unknown/legacy engine ids keep the FULL form — hiding controls must never
 *   happen on missing data.
 */
const ENGINE_FORM_CONTROLS: Record<string, EngineFormControls> = {
  pocket: {
    ...ALL_CONTROLS,
    speed: false,
    stability: false,
    quality: false,
    styleReferences: false,
    pauseProfile: false,
    cfgStrength: false,
    seed: false,
    fixDuration: false,
    targetRms: false,
    crossFade: false,
    swaySampling: false,
    odeMethod: false,
    removeSilence: false,
  },
};

/**
 * Form control visibility for an engine. Unknown/unloaded engines default to
 * the full form — hiding controls must never happen on missing data.
 */
export function formControlsForEngine(engineId: string | null | undefined): EngineFormControls {
  if (engineId && ENGINE_FORM_CONTROLS[engineId]) return ENGINE_FORM_CONTROLS[engineId];
  return { ...ALL_CONTROLS };
}

/**
 * Generation intent: a quick Pocket-powered draft or a real generation with
 * the selected engine. Shared by the Studio form, the generate API, and the
 * SpeechGeneration.kind marker so previews and finals can never be confused.
 */
export type GenerationMode = 'preview' | 'final';

/**
 * Resolve the TTS engine for a generation request.
 *
 * - `preview` ALWAYS uses Pocket TTS.
 * - `final` resolves to Pocket TTS: it is the application's sole voice
 *   engine. Legacy 'chatterbox'/'obi' selections collapse to Pocket — those
 *   engines were removed from the runtime in v1.2.0 and are rejected at the
 *   API schema layer before reaching this function.
 * - `mock` is preserved as development infrastructure only (the documented
 *   non-commercial provider the hermetic test suite and seeded demo profiles
 *   generate through); it is not a product engine and is never advertised.
 *
 * This is the single decision point for preview/final engine choice; both the
 * client and the server derive from it so they can never disagree.
 */
export function resolveEngineForMode(
  mode: GenerationMode,
  selectedEngine: string | null | undefined,
): string {
  if (mode === 'preview') return 'pocket';
  if (selectedEngine === 'mock') return 'mock';
  return 'pocket';
}

export function mapDeliveryToProvider(
  delivery: { speed?: number; exaggeration?: number; cfgWeight?: number; seed?: number; pitchSemitones?: number },
  engineId: string | null | undefined,
): MappedDelivery {
  const caps = capabilitiesForEngine(engineId);
  const mapped: MappedDelivery = { speed: delivery.speed ?? 1, ignored: [] };

  // Unsupported controls must never leak engine settings: the mapped value is
  // neutralized (not merely recorded as ignored) so adapters cannot observe a
  // control their engine cannot honor.
  if (caps.speedControl) mapped.speed = delivery.speed ?? 1;
  else {
    mapped.speed = 1;
    if (delivery.speed !== undefined && Math.abs(delivery.speed - 1) > 0.01) mapped.ignored.push('speed');
  }

  if (caps.exaggeration && delivery.exaggeration !== undefined) mapped.exaggeration = delivery.exaggeration;
  else if (delivery.exaggeration !== undefined) mapped.ignored.push('exaggeration');

  if (caps.cfgWeight && delivery.cfgWeight !== undefined) mapped.cfgWeight = delivery.cfgWeight;
  else if (delivery.cfgWeight !== undefined) mapped.ignored.push('cfgWeight');

  if (caps.seed && delivery.seed !== undefined && delivery.seed >= 0) mapped.seed = delivery.seed;
  else if (delivery.seed !== undefined && delivery.seed >= 0) mapped.ignored.push('seed');

  if (caps.pitchShift && delivery.pitchSemitones !== undefined) mapped.pitchSemitones = delivery.pitchSemitones;
  else if (delivery.pitchSemitones !== undefined) mapped.ignored.push('pitchSemitones');

  return mapped;
}
