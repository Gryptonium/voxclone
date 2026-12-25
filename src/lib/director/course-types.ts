/**
 * VoxClone Director — Course Production Mode types.
 *
 * Phase 1-3: Data model for structured lecture scripts with slide/section markers.
 */

// ---------------------------------------------------------------------------
// Marker types
// ---------------------------------------------------------------------------

export type SlideMarkerType =
  | 'slide'
  | 'section'
  | 'intro'
  | 'demo'
  | 'quiz'
  | 'summary'
  | 'conclusion'
  | 'transition';

export const SLIDE_MARKER_LABELS: Record<SlideMarkerType, string> = {
  slide: 'Slide',
  section: 'Section',
  intro: 'Introduction',
  demo: 'Demo',
  quiz: 'Quiz',
  summary: 'Summary',
  conclusion: 'Conclusion',
  transition: 'Transition',
};

export const SLIDE_MARKER_COLORS: Record<SlideMarkerType, string> = {
  slide: 'bg-signal-500/20 text-signal-700 dark:text-signal-300',
  section: 'bg-blue-500/20 text-blue-700 dark:text-blue-300',
  intro: 'bg-sky-500/20 text-sky-700 dark:text-sky-300',
  demo: 'bg-amber-500/20 text-amber-700 dark:text-amber-300',
  quiz: 'bg-purple-500/20 text-purple-700 dark:text-purple-300',
  summary: 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300',
  conclusion: 'bg-signal-600/20 text-signal-800 dark:text-signal-200',
  transition: 'bg-ink-500/20 text-ink-700 dark:text-ink-300',
};

// ---------------------------------------------------------------------------
// Lecture block (individual slide/section)
// ---------------------------------------------------------------------------

export type BlockAudioStatus = 'pending' | 'generating' | 'ready' | 'error' | 'skipped';

export interface LectureBlock {
  id: number;
  type: SlideMarkerType;
  title: string;
  /** Raw text including the marker. */
  rawText: string;
  /** Text to be spoken (marker removed). */
  spokenText: string;
  slideNumber?: number;
  order: number;
  /** Director plan for this block (if analyzed). */
  directorPlan?: import('./types').DeliveryPlan;
  audioStatus: BlockAudioStatus;
  audioUrl?: string;
  audioKey?: string;
  durationSeconds?: number;
  /** Error message if generation failed. */
  error?: string;
  /** Whether this block's script was modified after last generation. */
  modified?: boolean;
}

// ---------------------------------------------------------------------------
// Course lecture (full structured script)
// ---------------------------------------------------------------------------

export type LectureStatus = 'draft' | 'analyzing' | 'ready' | 'generating' | 'partial' | 'complete' | 'error';

export interface CourseLecture {
  id: string;
  createdAt: string;
  updatedAt: string;
  /** Course name. */
  course: string;
  /** Section name. */
  section: string;
  /** Lecture title. */
  lecture: string;
  /** Full raw script. */
  rawScript: string;
  /** Parsed blocks. */
  blocks: LectureBlock[];
  /** Global delivery instructions. */
  deliveryInstructions: string;
  /** Director preset ID. */
  directorPresetId?: string;
  /** Mastering preset. */
  masteringPreset?: string;
  /** Overall status. */
  status: LectureStatus;
  /** Voice ID used for generation. */
  voiceId?: string;
  /** Total duration in seconds. */
  totalDurationSeconds?: number;
  /** Full assembled audio URL. */
  assembledAudioUrl?: string;
  /** Mastered audio URL. */
  masteredAudioUrl?: string;
  /** Timing report. */
  timingReport?: TimingReportEntry[];
  /** Production manifest. */
  manifest?: ProductionManifest;
}

// ---------------------------------------------------------------------------
// Timing report (Phase 10)
// ---------------------------------------------------------------------------

export interface TimingReportEntry {
  blockId: number;
  slideNumber?: number;
  type: SlideMarkerType;
  title: string;
  /** Start time in seconds. */
  startTime: number;
  /** End time in seconds. */
  endTime: number;
  /** Duration in seconds. */
  durationSeconds: number;
  /** Formatted start time (mm:ss). */
  startTimeFormatted: string;
  /** Formatted end time (mm:ss). */
  endTimeFormatted: string;
}

// ---------------------------------------------------------------------------
// Production manifest (Phase 9)
// ---------------------------------------------------------------------------

export interface ProductionManifest {
  course: string;
  section: string;
  lecture: string;
  slideCount: number;
  voiceId: string;
  directorPresetId: string;
  masteringPreset: string;
  generatedFiles: ProductionFile[];
  totalDurationSeconds: number;
  createdAt: string;
  generatedAt: string;
}

export interface ProductionFile {
  filename: string;
  path: string;
  type: 'slide-audio' | 'full-lecture' | 'mastered' | 'manifest' | 'timing' | 'script';
  format: string;
  sizeBytes: number;
  durationSeconds?: number;
}
