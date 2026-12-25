/**
 * VoxClone Director — Course Project Management (Milestone 6)
 *
 * Full course hierarchy: Course → Sections → Lectures → Blocks/Slides
 * Persistent via JSON files in storage.
 */

import { randomUUID } from 'node:crypto';
import type {
  CourseLecture,
  LectureBlock,
  SlideMarkerType,
  BlockAudioStatus,
  TimingReportEntry,
  ProductionManifest,
} from './course-types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CourseProjectStatus = 'draft' | 'in-progress' | 'complete' | 'error';

export type LectureProductionStatus =
  | 'draft'
  | 'needs-analysis'
  | 'analyzed'
  | 'needs-generation'
  | 'generating'
  | 'generated'
  | 'needs-mastering'
  | 'mastering'
  | 'ready'
  | 'modified'
  | 'error';

export type QueueJobType = 'analyze' | 'generate' | 'assemble' | 'master';
export type QueueJobStatus = 'pending' | 'running' | 'complete' | 'failed' | 'cancelled';
export type QueueState = 'idle' | 'running' | 'paused' | 'cancelled';

export type InvalidationScope = 'none' | 'slides' | 'generation' | 'mastering' | 'all';

export interface CourseSection {
  id: string;
  order: number;
  title: string;
  lectures: CourseLectureEntry[];
}

export interface CourseLectureEntry {
  id: string;
  order: number;
  title: string;
  sectionId: string;
  /** Full lecture data including parsed blocks. */
  lecture: CourseLecture;
  /** Production status. */
  status: LectureProductionStatus;
  /** Whether this lecture overrides course defaults. */
  overrides?: Partial<CourseDefaults>;
  /** Error info if status is 'error'. */
  error?: string;
  /** Timestamps. */
  lastGeneratedAt?: string;
  lastMasteredAt?: string;
}

export interface CourseDefaults {
  voiceId: string;
  directorPresetId: string;
  deliveryInstructions: string;
  analysisMode: 'auto' | 'intelligent' | 'deterministic';
  qualityMode: string;
  masteringPreset: string;
  /** TTS engine for course production. Pocket TTS is the sole voice engine
   *  (v1.2.0); legacy projects that stored 'chatterbox' resolve to Pocket at
   *  generation time. Entitlements are enforced at generation regardless. */
  engine?: 'pocket' | 'mock';
}

export interface PronunciationGlossaryEntry {
  term: string;
  pronunciation: string;
  language: string;
  notes?: string;
  addedAt: string;
  source: 'course' | 'user' | 'detected';
}

export interface QueueJob {
  id: string;
  type: QueueJobType;
  lectureId: string;
  sectionId: string;
  blockId?: number; // for single-slide generation
  status: QueueJobStatus;
  error?: string;
  startedAt?: string;
  completedAt?: string;
  /** Dependency: must complete before this job runs. */
  dependsOn?: string;
}

export interface ProductionQueue {
  id: string;
  courseId: string;
  state: QueueState;
  jobs: QueueJob[];
  currentJobId?: string;
  startedAt?: string;
  pausedAt?: string;
  completedAt?: string;
  /** For resume after restart. */
  totalJobs: number;
  completedJobs: number;
  failedJobs: number;
}

export interface CourseStatistics {
  totalSections: number;
  totalLectures: number;
  totalSlides: number;
  generatedSlides: number;
  totalNarrationSeconds: number;
  totalGenerationSeconds: number;
  cacheHits: number;
  regenerations: number;
  errors: number;
}

export interface ProductionMetrics {
  lecturesCount: number;
  slidesCount: number;
  audioDurationSeconds: number;
  generationTimeSeconds: number;
  cacheHits: number;
  regenerations: number;
  errors: number;
  completedAt?: string;
  estimatedRemainingSeconds?: number;
}

export interface ProductionReport {
  courseId: string;
  courseName: string;
  completedAt: string;
  statistics: CourseStatistics;
  errors: Array<{
    lectureId: string;
    sectionId: string;
    blockId?: number;
    reason: string;
  }>;
  manifest: CourseManifest;
}

export interface CourseManifest {
  course: string;
  description?: string;
  voiceId: string;
  directorPresetId: string;
  deliveryInstructions: string;
  analysisMode: string;
  masteringPreset: string;
  sections: Array<{
    id: string;
    title: string;
    lectures: Array<{
      id: string;
      title: string;
      slideCount: number;
      durationSeconds: number;
      status: string;
      generatedAt?: string;
    }>;
  }>;
  totalSlides: number;
  totalDurationSeconds: number;
  createdAt: string;
  generatedAt: string;
}

export interface BackupData {
  version: number;
  exportedAt: string;
  project: CourseProjectData;
  pronunciationGlossary: PronunciationGlossaryEntry[];
  queueState?: ProductionQueue;
  statistics?: CourseStatistics;
}

export interface CourseProjectData {
  id: string;
  name: string;
  description?: string;
  status: CourseProjectStatus;
  defaults: CourseDefaults;
  sections: CourseSection[];
  createdAt: string;
  updatedAt: string;
  /** Whether voice/mastering are locked course-wide. */
  voiceLocked: boolean;
  masteringLocked: boolean;
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_COURSE_DEFAULTS: CourseDefaults = {
  voiceId: '',
  directorPresetId: 'professional-instructor',
  deliveryInstructions: '',
  analysisMode: 'auto',
  qualityMode: 'balanced',
  masteringPreset: 'udemy-course',
  engine: 'pocket',
};

export function createCourseProject(params: {
  name: string;
  description?: string;
  defaults?: Partial<CourseDefaults>;
}): CourseProjectData {
  const now = new Date().toISOString();
  return {
    id: `course-${Date.now()}-${randomUUID().slice(0, 8)}`,
    name: params.name,
    description: params.description,
    status: 'draft',
    defaults: { ...DEFAULT_COURSE_DEFAULTS, ...params.defaults },
    sections: [],
    createdAt: now,
    updatedAt: now,
    voiceLocked: false,
    masteringLocked: false,
  };
}

export function createSection(params: {
  title: string;
  order: number;
}): CourseSection {
  return {
    id: `section-${Date.now()}-${randomUUID().slice(0, 8)}`,
    order: params.order,
    title: params.title,
    lectures: [],
  };
}

// ---------------------------------------------------------------------------
// Effective defaults (course defaults + per-lecture overrides)
// ---------------------------------------------------------------------------

export function getEffectiveDefaults(
  course: CourseProjectData,
  lecture: CourseLectureEntry,
): CourseDefaults {
  if (!lecture.overrides) return course.defaults;
  return { ...course.defaults, ...lecture.overrides };
}

// ---------------------------------------------------------------------------
// Production status computation
// ---------------------------------------------------------------------------

export function computeLectureStatus(lecture: CourseLectureEntry): LectureProductionStatus {
  const blocks = lecture.lecture.blocks;
  if (!blocks || blocks.length === 0) return 'draft';

  const statuses = blocks.map((b) => b.audioStatus);
  const allReady = statuses.every((s) => s === 'ready');
  const allPending = statuses.every((s) => s === 'pending');
  const anyError = statuses.some((s) => s === 'error');
  const anyReady = statuses.some((s) => s === 'ready');

  if (anyError && anyReady) return 'modified';
  if (anyError) return 'error';
  if (allReady && lecture.lecture.masteredAudioUrl) return 'ready';
  if (allReady) return 'needs-mastering';
  if (allPending) return 'needs-generation';
  if (anyReady) return 'needs-generation';
  return 'needs-generation';
}

// ---------------------------------------------------------------------------
// Production queue helpers
// ---------------------------------------------------------------------------

export function buildProductionQueue(
  courseId: string,
  lectureEntries: CourseLectureEntry[],
  mode: 'all' | 'missing' | 'modified' | 'selected',
  selectedIds?: string[],
): ProductionQueue {
  const jobs: QueueJob[] = [];

  for (const entry of lectureEntries) {
    if (mode === 'selected' && selectedIds && !selectedIds.includes(entry.id)) continue;

    const blocks = entry.lecture.blocks;
    const needsAnalysis = !blocks.some((b) => b.directorPlan);
    const needsGeneration = blocks.some(
      (b) => b.audioStatus === 'pending' || b.audioStatus === 'error' || b.modified,
    );
    const needsMastering = needsGeneration && !entry.lecture.masteredAudioUrl;

    if (mode === 'missing') {
      if (!needsAnalysis && !needsGeneration && !needsMastering) continue;
    }
    if (mode === 'modified') {
      if (!entry.overrides && entry.status !== 'modified') continue;
    }

    if (needsAnalysis) {
      jobs.push({
        id: `job-${Date.now()}-${randomUUID().slice(0, 8)}`,
        type: 'analyze',
        lectureId: entry.id,
        sectionId: entry.sectionId,
        status: 'pending',
      });
    }

    if (needsGeneration) {
      const genJobId = `job-${Date.now()}-${randomUUID().slice(0, 8)}`;
      jobs.push({
        id: genJobId,
        type: 'generate',
        lectureId: entry.id,
        sectionId: entry.sectionId,
        status: 'pending',
        dependsOn: needsAnalysis ? jobs[jobs.length - 1]?.id : undefined,
      });

      jobs.push({
        id: `job-${Date.now()}-${randomUUID().slice(0, 8)}`,
        type: 'assemble',
        lectureId: entry.id,
        sectionId: entry.sectionId,
        status: 'pending',
        dependsOn: genJobId,
      });
    }

    if (needsMastering) {
      const masterJobId = `job-${Date.now()}-${randomUUID().slice(0, 8)}`;
      jobs.push({
        id: masterJobId,
        type: 'master',
        lectureId: entry.id,
        sectionId: entry.sectionId,
        status: 'pending',
        dependsOn: jobs[jobs.length - 1]?.id,
      });
    }
  }

  return {
    id: `queue-${Date.now()}-${randomUUID().slice(0, 8)}`,
    courseId,
    state: 'idle',
    jobs,
    totalJobs: jobs.length,
    completedJobs: 0,
    failedJobs: 0,
  };
}

// ---------------------------------------------------------------------------
// Invalidation
// ---------------------------------------------------------------------------

export function computeInvalidationScope(
  changeType: 'script' | 'voice' | 'mastering' | 'director' | 'export',
): InvalidationScope {
  switch (changeType) {
    case 'script':
      return 'slides'; // only affected slides
    case 'voice':
      return 'all'; // all generated speech stale
    case 'mastering':
      return 'mastering'; // raw stays, mastered stale
    case 'director':
      return 'generation'; // plans + speech stale
    case 'export':
      return 'none'; // just re-export
  }
}

export function applyInvalidation(
  lecture: CourseLectureEntry,
  scope: InvalidationScope,
  changedBlockId?: number,
): CourseLectureEntry {
  if (scope === 'none') return lecture;

  const updatedBlocks = lecture.lecture.blocks.map((block) => {
    if (scope === 'slides' && changedBlockId !== undefined) {
      if (block.id !== changedBlockId) return block;
      return {
        ...block,
        audioStatus: 'pending' as BlockAudioStatus,
        directorPlan: undefined,
        audioUrl: undefined,
        audioKey: undefined,
        durationSeconds: undefined,
        modified: true,
        error: undefined,
      };
    }

    if (scope === 'mastering') {
      // Keep raw audio, only mark mastered as stale
      return block;
    }

    if (scope === 'generation' || scope === 'all') {
      return {
        ...block,
        audioStatus: 'pending' as BlockAudioStatus,
        directorPlan: scope === 'all' ? undefined : block.directorPlan,
        audioUrl: undefined,
        audioKey: undefined,
        durationSeconds: undefined,
        modified: true,
        error: undefined,
      };
    }

    return block;
  });

  return {
    ...lecture,
    lecture: {
      ...lecture.lecture,
      blocks: updatedBlocks,
      // If voice changed or generation invalidated, clear assembled/mastered
      assembledAudioUrl:
        scope === 'all' || scope === 'generation' ? undefined : lecture.lecture.assembledAudioUrl,
      masteredAudioUrl:
        scope === 'all' || scope === 'generation' || scope === 'mastering'
          ? undefined
          : lecture.lecture.masteredAudioUrl,
    },
    status: 'modified',
    error: undefined,
  };
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

export function computeCourseStatistics(project: CourseProjectData): CourseStatistics {
  let totalSlides = 0;
  let generatedSlides = 0;
  let totalNarrationSeconds = 0;
  let errors = 0;

  for (const section of project.sections) {
    for (const entry of section.lectures) {
      const blocks = entry.lecture.blocks ?? [];
      totalSlides += blocks.length;
      generatedSlides += blocks.filter((b) => b.audioStatus === 'ready').length;
      totalNarrationSeconds += entry.lecture.totalDurationSeconds ?? 0;
      if (entry.status === 'error') errors++;
    }
  }

  return {
    totalSections: project.sections.length,
    totalLectures: project.sections.reduce((sum, s) => sum + s.lectures.length, 0),
    totalSlides,
    generatedSlides,
    totalNarrationSeconds,
    totalGenerationSeconds: 0,
    cacheHits: 0,
    regenerations: 0,
    errors,
  };
}

// ---------------------------------------------------------------------------
// ETA estimation
// ---------------------------------------------------------------------------

export function estimateRemainingTime(
  completedJobs: number,
  totalJobs: number,
  elapsedMs: number,
): number | undefined {
  if (completedJobs === 0) return undefined;
  const avgPerJob = elapsedMs / completedJobs;
  const remaining = totalJobs - completedJobs;
  return Math.round((remaining * avgPerJob) / 1000);
}

// ---------------------------------------------------------------------------
// Production report
// ---------------------------------------------------------------------------

export function buildProductionReport(
  project: CourseProjectData,
  glossary: PronunciationGlossaryEntry[],
): ProductionReport {
  const stats = computeCourseStatistics(project);
  const errors: ProductionReport['errors'] = [];

  for (const section of project.sections) {
    for (const entry of section.lectures) {
      if (entry.status === 'error' && entry.error) {
        errors.push({
          lectureId: entry.id,
          sectionId: section.id,
          reason: entry.error,
        });
      }
      for (const block of entry.lecture.blocks ?? []) {
        if (block.audioStatus === 'error' && block.error) {
          errors.push({
            lectureId: entry.id,
            sectionId: section.id,
            blockId: block.id,
            reason: block.error,
          });
        }
      }
    }
  }

  const manifest: CourseManifest = {
    course: project.name,
    description: project.description,
    voiceId: project.defaults.voiceId,
    directorPresetId: project.defaults.directorPresetId,
    deliveryInstructions: project.defaults.deliveryInstructions,
    analysisMode: project.defaults.analysisMode,
    masteringPreset: project.defaults.masteringPreset,
    sections: project.sections.map((s) => ({
      id: s.id,
      title: s.title,
      lectures: s.lectures.map((l) => ({
        id: l.id,
        title: l.title,
        slideCount: l.lecture.blocks?.length ?? 0,
        durationSeconds: l.lecture.totalDurationSeconds ?? 0,
        status: l.status,
        generatedAt: l.lastGeneratedAt,
      })),
    })),
    totalSlides: stats.totalSlides,
    totalDurationSeconds: stats.totalNarrationSeconds,
    createdAt: project.createdAt,
    generatedAt: new Date().toISOString(),
  };

  return {
    courseId: project.id,
    courseName: project.name,
    completedAt: new Date().toISOString(),
    statistics: stats,
    errors,
    manifest,
  };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export function searchCourse(
  project: CourseProjectData,
  query: string,
): Array<{
  sectionId: string;
  lectureId: string;
  blockId?: number;
  matchType: 'title' | 'text' | 'term';
  snippet: string;
}> {
  const results: Array<{
    sectionId: string;
    lectureId: string;
    blockId?: number;
    matchType: 'title' | 'text' | 'term';
    snippet: string;
  }> = [];
  const q = query.toLowerCase();

  for (const section of project.sections) {
    for (const entry of section.lectures) {
      // Search lecture title
      if (entry.title.toLowerCase().includes(q)) {
        results.push({
          sectionId: section.id,
          lectureId: entry.id,
          matchType: 'title',
          snippet: entry.title,
        });
      }
      // Search block text
      for (const block of entry.lecture.blocks ?? []) {
        if (block.spokenText.toLowerCase().includes(q)) {
          const idx = block.spokenText.toLowerCase().indexOf(q);
          const start = Math.max(0, idx - 40);
          const end = Math.min(block.spokenText.length, idx + q.length + 40);
          results.push({
            sectionId: section.id,
            lectureId: entry.id,
            blockId: block.id,
            matchType: 'text',
            snippet: `...${block.spokenText.slice(start, end)}...`,
          });
        }
      }
    }
  }

  return results;
}
