/**
 * VoxClone Director — data model.
 *
 * Director analyzes a narration script + delivery instructions and produces
  * a structured DeliveryPlan the voice engine can execute segment by segment.
 */

// ---------------------------------------------------------------------------
// Analysis engine modes
// ---------------------------------------------------------------------------

export type AnalysisEngine = 'auto' | 'intelligent' | 'deterministic';

export const ANALYSIS_ENGINE_LABELS: Record<AnalysisEngine, string> = {
  auto: 'Auto',
  intelligent: 'Intelligent (Ollama)',
  deterministic: 'Deterministic',
};

export const ANALYSIS_ENGINE_DESCRIPTIONS: Record<AnalysisEngine, string> = {
  auto: 'Use Ollama when available, fall back to deterministic analysis automatically.',
  intelligent: 'Use local Ollama for semantic analysis. Falls back to deterministic only on error.',
  deterministic: 'Use the built-in rule-based analyzer. No AI model required.',
};

// ---------------------------------------------------------------------------
// Director Intelligence Profiles (Phase 2)
// ---------------------------------------------------------------------------

export type DirectorProfile = 'fast' | 'balanced' | 'deep';

export const DIRECTOR_PROFILE_LABELS: Record<DirectorProfile, string> = {
  fast: 'Fast',
  balanced: 'Balanced',
  deep: 'Deep',
};

export const DIRECTOR_PROFILE_DESCRIPTIONS: Record<DirectorProfile, string> = {
  fast: 'Quick narration planning with the smallest suitable model.',
  balanced: 'Good semantic quality with practical CPU speed.',
  deep: 'Maximum analysis quality using the strongest available model.',
};

export interface DirectorProfileConfig {
  /** Model size preference: prefer models <= this param count. */
  maxParamsBillions: number;
  /** Timeout in ms for this profile. */
  timeoutMs: number;
  /** num_ctx to use. */
  contextSize: number;
  /** num_predict cap. */
  maxPredict: number;
  /** Description shown in UI. */
  description: string;
}

export const DIRECTOR_PROFILES: Record<DirectorProfile, DirectorProfileConfig> = {
  fast: {
    maxParamsBillions: 4.5,
    timeoutMs: 120_000,
    contextSize: 4096,
    maxPredict: 2048,
    description: 'Quick analysis — uses the smallest available model.',
  },
  balanced: {
    maxParamsBillions: 8.5,
    timeoutMs: 180_000,
    contextSize: 8192,
    maxPredict: 4096,
    description: 'Best quality/speed trade-off for typical narration.',
  },
  deep: {
    maxParamsBillions: 100,
    timeoutMs: 300_000,
    contextSize: 16384,
    maxPredict: 4096,
    description: 'Maximum analysis quality — may be slow on CPU.',
  },
};

/** Parse parameter size string like "11.9B" to a number. */
export function parseParamSize(s: string): number {
  const match = s.match(/([\d.]+)\s*[bB]/);
  return match ? parseFloat(match[1]) : 999;
}

/** Select the best model for a profile from available models. */
export function selectModelForProfile(
  models: OllamaModelInfo[],
  profile: DirectorProfile,
  preferredModel?: string,
): string | null {
  if (models.length === 0) return null;

  // If preferred model is available, use it
  if (preferredModel && models.some((m) => m.name === preferredModel || m.name.startsWith(preferredModel + ':'))) {
    return preferredModel;
  }

  const config = DIRECTOR_PROFILES[profile];

  // Filter models that fit within the param budget
  const suitable = models
    .filter((m) => parseParamSize(m.parameterSize) <= config.maxParamsBillions)
    .sort((a, b) => parseParamSize(a.parameterSize) - parseParamSize(b.parameterSize));

  if (suitable.length === 0) {
    // No model small enough — pick the smallest available
    const smallest = [...models].sort((a, b) => parseParamSize(a.parameterSize) - parseParamSize(b.parameterSize))[0];
    return smallest?.name ?? null;
  }

  // Pick the largest suitable model (best quality within budget)
  return suitable[suitable.length - 1].name;
}

// ---------------------------------------------------------------------------
// Ollama model info
// ---------------------------------------------------------------------------

export interface OllamaModelInfo {
  name: string;
  size: number;
  parameterSize: string;
  family: string;
  contextLength: number;
}

export interface OllamaHealthStatus {
  available: boolean;
  models: OllamaModelInfo[];
  selectedModel?: string;
  endpoint: string;
  latencyMs?: number;
  error?: string;
}

// ---------------------------------------------------------------------------
// Segment purpose categories (deterministic analysis)
// ---------------------------------------------------------------------------

export type SegmentPurpose =
  | 'introduction'
  | 'welcome'
  | 'explanation'
  | 'definition'
  | 'technical-concept'
  | 'key-concept'
  | 'technical-term'
  | 'example'
  | 'comparison'
  | 'question'
  | 'warning'
  | 'instruction'
  | 'transition'
  | 'summary'
  | 'conclusion'
  | 'call-to-action'
  | 'motivational'
  | 'general';

export const SEGMENT_PURPOSE_LABELS: Record<SegmentPurpose, string> = {
  introduction: 'Introduction',
  welcome: 'Welcome',
  explanation: 'Explanation',
  definition: 'Definition',
  'technical-concept': 'Technical Concept',
  'key-concept': 'Key Concept',
  'technical-term': 'Technical Term',
  example: 'Example',
  comparison: 'Comparison',
  question: 'Question',
  warning: 'Warning',
  instruction: 'Instruction',
  transition: 'Transition',
  summary: 'Summary',
  conclusion: 'Conclusion',
  'call-to-action': 'Call to Action',
  motivational: 'Motivational',
  general: 'General',
};

export const SEGMENT_PURPOSE_COLORS: Record<SegmentPurpose, string> = {
  introduction: 'bg-signal-500/20 text-signal-700 dark:text-signal-300',
  welcome: 'bg-signal-400/20 text-signal-600 dark:text-signal-400',
  explanation: 'bg-blue-500/20 text-blue-700 dark:text-blue-300',
  definition: 'bg-sky-500/20 text-sky-700 dark:text-sky-300',
  'technical-concept': 'bg-violet-500/20 text-violet-700 dark:text-violet-300',
  'key-concept': 'bg-amber-500/20 text-amber-700 dark:text-amber-300',
  'technical-term': 'bg-purple-500/20 text-purple-700 dark:text-purple-300',
  example: 'bg-green-500/20 text-green-700 dark:text-green-300',
  comparison: 'bg-teal-500/20 text-teal-700 dark:text-teal-300',
  question: 'bg-cyan-500/20 text-cyan-700 dark:text-cyan-300',
  warning: 'bg-rec-500/20 text-rec-700 dark:text-rec-300',
  instruction: 'bg-orange-500/20 text-orange-700 dark:text-orange-300',
  transition: 'bg-ink-500/20 text-ink-700 dark:text-ink-300',
  summary: 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300',
  conclusion: 'bg-signal-600/20 text-signal-800 dark:text-signal-200',
  'call-to-action': 'bg-rose-500/20 text-rose-700 dark:text-rose-300',
  motivational: 'bg-yellow-500/20 text-yellow-700 dark:text-yellow-300',
  general: 'bg-ink-200/20 text-ink-600 dark:text-ink-400',
};

// ---------------------------------------------------------------------------
// Director status
// ---------------------------------------------------------------------------

export type DirectorStatus =
  | 'idle'
  | 'analyzing'
  | 'plan-ready'
  | 'generating'
  | 'assembling'
  | 'complete'
  | 'error';

export const DIRECTOR_STATUS_LABELS: Record<DirectorStatus, string> = {
  idle: 'Director Ready',
  analyzing: 'Analyzing Script',
  'plan-ready': 'Plan Ready',
  generating: 'Generating Segment',
  assembling: 'Assembling Audio',
  complete: 'Complete',
  error: 'Error',
};

// ---------------------------------------------------------------------------
// Delivery Plan
// ---------------------------------------------------------------------------

export interface DirectorOverall {
  style: string;
  pace: string;
  energy: string;
  expressiveness: string;
  /** Delivery controls resolved from the overall delivery instructions. */
  exaggeration?: number;
  cfgWeight?: number;
  speed?: number;
}

export interface DirectorSegment {
  id: number;
  text: string;
  purpose: SegmentPurpose;
  tone: string;
  speed: number;
  energy: string;
  emphasis: string[];
  pauseAfterMs: number;
  /** Engine-specific delivery controls for this segment. */
  exaggeration?: number;
  cfgWeight?: number;
  /** Generation status per segment. */
  status?: 'pending' | 'generating' | 'complete' | 'error' | 'cached';
  /** Audio result for this segment. */
  audioUrl?: string;
  audioDuration?: number;
  /** Time taken to generate this segment (ms). */
  generationTimeMs?: number;
  /** Error message if generation failed. */
  generationError?: string;
  // --- Continuity metadata (Phase 11) ---
  /** Purpose of the preceding segment (0 for first). */
  previousPurpose?: SegmentPurpose | null;
  /** Purpose of the following segment (null for last). */
  nextPurpose?: SegmentPurpose | null;
  /** Whether this segment continues the previous sentence/thought. */
  isContinuation?: boolean;
  /** Position within its paragraph (0-indexed). */
  paragraphPosition?: number;
  // --- Intelligence metadata (Phase 5) ---
  /** Concise rationale for the delivery choice (e.g. "Technical definition — slower for clarity."). */
  rationale?: string;
  /** Ollama confidence in this segment's analysis (0-1). */
  confidence?: number;
}

export interface DeliveryPlan {
  id: string;
  createdAt: string;
  script: string;
  deliveryInstructions: string;
  overall: DirectorOverall;
  segments: DirectorSegment[];
  /** Estimated total duration in seconds. */
  estimatedDurationSeconds: number;
  /** Quality mode for generation. */
  quality?: 'fast' | 'balanced' | 'high';
  // --- Intelligence metadata ---
  /** Which analysis engine produced this plan. */
  engine?: AnalysisEngine;
  /** Director intelligence profile used (if any). */
  profile?: DirectorProfile;
  /** Ollama model name used (if any). */
  modelUsed?: string;
  /** Time taken for analysis (ms). */
  analysisTimeMs?: number;
  /** Cache fingerprint for Ollama analysis. */
  cacheFingerprint?: string;
  // --- Mastering metadata ---
  /** Storage key for the raw narration audio. */
  rawAudioKey?: string;
  /** Storage key for the mastered narration audio. */
  masteredAudioKey?: string;
  /** Mastering report (if applied). */
  masteringReport?: import('./narration-mastering').MasteringReport;
}

// ---------------------------------------------------------------------------
// Director presets
// ---------------------------------------------------------------------------

export interface DirectorPreset {
  id: string;
  name: string;
  description: string;
  icon: string;
  /** Base delivery instructions this preset generates. */
  deliveryInstructions: string;
  /** Default delivery controls. */
  defaults: {
    exaggeration: number;
    cfgWeight: number;
    speed: number;
  };
}
