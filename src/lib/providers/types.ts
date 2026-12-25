import 'server-only';
import type { SynthesisQuality } from '../synthesis-progress';

/**
 * VoiceProvider — the pluggable interface for voice-cloning backends.
 * Implementations: mock (local development), elevenlabs (hosted API),
 * selfhosted (template for a self-hosted open-source model).
 *
 * Contract notes:
 * - Providers return raw audio bytes; the application owns storage.
 * - Provider identifiers are opaque strings stored on the VoiceProfile row.
 * - createVoiceProfile may be called more than once (as samples are added):
 *   once at profile creation (usually with zero samples) and again after each
 *   sample upload. `existingProviderProfileId` carries the previously stored
 *   provider id so providers can replace their remote voice instead of
 *   orphaning it. Providers with no samples should return a "pending" status
 *   without making remote calls.
 * - To upload sample audio, providers call `sample.readAudio()`, which fetches
 *   the stored bytes (preferring the normalized WAV) through the app's
 *   storage layer — providers stay storage-agnostic.
 */

export interface ProviderSampleRef {
  /** App-internal sample id (stable identifier). */
  id: string;
  durationSeconds: number;
  format: string;
  /** Content hash of the stored sample (useful for change detection). */
  sha256?: string;
  /** Fetch the sample's audio bytes (normalized WAV when available, else original). */
  readAudio?: () => Promise<Buffer>;
}

export interface CreateVoiceInput {
  externalUserId: string;
  name: string;
  speakerName: string;
  samples: ProviderSampleRef[];
  /** Previously stored provider profile id (from the VoiceProfile row). */
  existingProviderProfileId?: string;
}

export interface ProviderVoiceStatus {
  status: 'pending' | 'ready' | 'failed';
  detail?: string;
}

export interface ProviderHealth {
  ok: boolean;
  detail?: string;
}

export type OutputFormat = 'wav' | 'mp3';

export interface GenerateSpeechInput {
  providerProfileId: string;
  text: string;
  language: string;
  speed: number; // 0.5 - 2.0
  stability: number; // 0 - 1
  outputFormat: OutputFormat;
  includeAudibleDisclosure: boolean;
  /**
   * Quality/speed tradeoff (defaults to 'balanced'). Step-based local engines
   * map this to their diffusion step count — 'fast' uses fewer steps for a
   * proportionally shorter generation at a slightly rougher timbre. Hosted
   * providers ignore it.
   */
  quality?: SynthesisQuality;

  // --- Real delivery controls (engines that support them; hosted/mock providers ignore) ---
  /** Delivery style reference for the voice (per-voice style library). */
  style?: string;
  /** Guidance strength (0-5, default 2). Higher = follows the reference closer. */
  cfgStrength?: number;
  /** Deterministic seed (-1 = random, the default). */
  seed?: number;
  /** Exact synthesis duration in seconds (legacy fix_duration control). */
  fixDuration?: number;
  /** Output loudness normalization target (0.01-0.3, default 0.1). */
  targetRms?: number;
  /** Cross-fade duration between text chunks in seconds (default 0.15). */
  crossFadeDuration?: number;
  /** Remove leading/trailing silence (post-processing). */
  removeSilence?: boolean;
  /** Sway-sampling schedule coefficient (-1 = off, the default; 0.5 recommended). */
  swaySamplingCoef?: number;
  /** ODE solver method — validated server-side; only honored at server startup. */
  odeMethod?: 'euler' | 'midpoint' | 'rk4';
  /** Post-processing pause level (silence at estimated sentence boundaries). */
  pauseProfile?: 'none' | 'short' | 'natural' | 'long';
  /** Post-processing pitch shift in semitones (±12); duration preserved. */
  pitchSemitones?: number;
}

export interface GeneratedSpeech {
  audio: Buffer;
  durationSeconds: number;
  format: OutputFormat;
  /** Metadata embedded into the file (e.g. RIFF INFO / ID3). */
  metadata: Record<string, string>;
  providerName: string;
  /** Whether the audible AI-disclosure was actually applied to the audio. */
  audibleDisclosureApplied: boolean;
}

export interface VoiceProvider {
  readonly id: string;
  readonly displayName: string;

  createVoiceProfile(input: CreateVoiceInput): Promise<{ providerProfileId: string; status: ProviderVoiceStatus }>;
  getVoiceProfileStatus(providerProfileId: string): Promise<ProviderVoiceStatus>;
  generateSpeech(input: GenerateSpeechInput): Promise<GeneratedSpeech>;
  deleteVoiceProfile(providerProfileId: string): Promise<void>;

  /**
   * Optional live liveness probe (e.g. GET {base}/health with a short
   * timeout). Local providers implement it so the UI can surface server
   * status; hosted providers and the mock omit it (assumed up). Must never
   * throw — report `ok: false` instead.
   */
  health?(): Promise<ProviderHealth>;

  // --- Optional delivery-style library (legacy F5-era engine only) ---
  listStyles?(voiceId: string): Promise<{ name: string; refText: string }[]>;
  createStyle?(voiceId: string, input: { name: string; audio: Buffer; transcript?: string }): Promise<void>;
  updateStyle?(voiceId: string, style: string, input: { name?: string; transcript?: string }): Promise<void>;
  deleteStyle?(voiceId: string, style: string): Promise<void>;
  getStyleAudio?(voiceId: string, style: string): Promise<Buffer>;
}
