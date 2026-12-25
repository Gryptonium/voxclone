/**
 * VoxClone Quality Lab — Data Model Types
 *
 * QA results, issues, metrics, and configuration for audio quality analysis.
 */

// ---------------------------------------------------------------------------
// Severity
// ---------------------------------------------------------------------------

export type QASeverity = 'info' | 'warning' | 'critical';

export const QA_SEVERITY_LABELS: Record<QASeverity, string> = {
  info: 'Info',
  warning: 'Warning',
  critical: 'Critical',
};

export const QA_SEVERITY_COLORS: Record<QASeverity, string> = {
  info: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',
  warning: 'bg-signal-100 text-signal-800 dark:bg-signal-900/40 dark:text-signal-300',
  critical: 'bg-rec-100 text-rec-800 dark:bg-rec-900/40 dark:text-rec-300',
};

// ---------------------------------------------------------------------------
// QA Status
// ---------------------------------------------------------------------------

export type QAStatus = 'pass' | 'review' | 'failed' | 'pending';

export const QA_STATUS_LABELS: Record<QAStatus, string> = {
  pass: 'Pass',
  review: 'Review',
  failed: 'Failed',
  pending: 'Pending',
};

// ---------------------------------------------------------------------------
// Issue Types
// ---------------------------------------------------------------------------

export type QAIssueType =
  | 'empty-audio'
  | 'invalid-format'
  | 'clipping'
  | 'silence-dominant'
  | 'leading-silence'
  | 'trailing-silence'
  | 'unexpected-silence'
  | 'duration-anomaly'
  | 'generation-speed-anomaly'
  | 'truncation'
  | 'repetition'
  | 'pronunciation-review'
  | 'loudness-inconsistency'
  | 'voice-inconsistency'
  | 'wrong-asset'
  | 'boundary-artifact'
  | 'transcription-mismatch';

// ---------------------------------------------------------------------------
// QA Issue
// ---------------------------------------------------------------------------

export interface QAIssue {
  type: QAIssueType;
  severity: QASeverity;
  message: string;
  /** Time offset in seconds where the issue starts (if applicable). */
  startTime?: number;
  /** Time offset in seconds where the issue ends (if applicable). */
  endTime?: number;
  /** Confidence 0–1 that the flagged issue is a real problem. */
  confidence?: number;
  /** Technical details for evidence-based review. */
  details?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Audio Metrics
// ---------------------------------------------------------------------------

export interface AudioMetrics {
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  /** Peak amplitude (0–1). */
  peakAmplitude: number;
  /** RMS loudness in dB. */
  loudnessDb: number | null;
  /** Fraction of audio that is silence (below threshold). 0–1. */
  silenceRatio: number;
  /** Leading silence duration in seconds. */
  leadingSilenceSeconds: number;
  /** Trailing silence duration in seconds. */
  trailingSilenceSeconds: number;
  /** Whether clipping was detected. */
  clipping: boolean;
  /** Number of samples near digital maximum (potential clipping). */
  clippedSampleCount: number;
  /** File size in bytes. */
  fileSizeBytes: number;
}

// ---------------------------------------------------------------------------
// QA Result
// ---------------------------------------------------------------------------

export interface AudioQAResult {
  /** Unique QA result ID. */
  id: string;
  /** ID of the asset being analyzed (lecture ID, block ID, generation ID). */
  assetId: string;
  /** Type of asset. */
  assetType: 'block' | 'lecture' | 'generation';
  /** When QA was performed. */
  analyzedAt: string;
  /** Overall QA status. */
  status: QAStatus;
  /** Optional numeric score (0–100). Transparent and secondary. */
  score?: number;
  /** All detected issues. */
  issues: QAIssue[];
  /** Technical audio metrics. */
  metrics: AudioMetrics;
  /** QA mode used. */
  mode: 'fast' | 'deep';
  /** Expected script text (for deep QA). */
  expectedScript?: string;
  /** Transcription result (for deep QA when ASR is available). */
  transcription?: string;
  /** Word error rate (for deep QA with transcription). */
  wordErrorRate?: number;
  /** User review decision. */
  userDecision?: 'accepted' | 'regenerated' | 'false-positive';
  /** When the user made their decision. */
  decidedAt?: string;
}

// ---------------------------------------------------------------------------
// QA Summary (for course-level view)
// ---------------------------------------------------------------------------

export interface QASummary {
  totalAssets: number;
  passed: number;
  review: number;
  critical: number;
  failed: number;
  /** User-accepted false positives. */
  accepted: number;
  /** Assets not yet QA'd. */
  pending: number;
  results: AudioQAResult[];
}

// ---------------------------------------------------------------------------
// QA Settings
// ---------------------------------------------------------------------------

export interface QASettings {
  /** Run fast QA automatically after generation. */
  autoFastQA: boolean;
  /** Run deep QA before export. */
  deepQABeforeExport: boolean;
  /** Check pronunciation against glossary. */
  checkPronunciation: boolean;
  /** Check for clipping. */
  checkClipping: boolean;
  /** Check for silence issues. */
  checkSilence: boolean;
  /** Strictness level. */
  strictness: 'relaxed' | 'normal' | 'strict';
}

export const DEFAULT_QA_SETTINGS: QASettings = {
  autoFastQA: true,
  deepQABeforeExport: true,
  checkPronunciation: true,
  checkClipping: true,
  checkSilence: true,
  strictness: 'normal',
};

// ---------------------------------------------------------------------------
// QA Rules Version (for cache invalidation)
// ---------------------------------------------------------------------------

export const QA_RULES_VERSION = '1.0.0';

/** Fingerprint for cache: audio hash + script + rules version + glossary hash. */
export function qaCacheFingerprint(audioHash: string, script: string, glossaryHash: string): string {
  return `${audioHash}:${script.length}:${QA_RULES_VERSION}:${glossaryHash}`;
}
