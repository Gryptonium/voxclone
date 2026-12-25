/**
 * VoxClone Director — Course Export
 *
 * Generates export packages with organized directory structure,
 * manifests, timing reports, and production reports.
 */

import 'server-only';
import type {
  CourseProjectData,
  CourseManifest,
  ProductionReport,
  CourseStatistics,
  PronunciationGlossaryEntry,
} from './course-project';
import { buildProductionReport, computeCourseStatistics } from './course-project';

// ---------------------------------------------------------------------------
// Export structure
// ---------------------------------------------------------------------------

export interface CourseExportPackage {
  /** Directory name for the course. */
  directoryName: string;
  /** Course manifest. */
  manifest: CourseManifest;
  /** Production report. */
  productionReport: ProductionReport;
  /** Pronunciation glossary. */
  glossary: PronunciationGlossaryEntry[];
  /** Lecture export entries. */
  lectures: LectureExportEntry[];
  /** Summary statistics. */
  statistics: CourseStatistics;
}

export interface LectureExportEntry {
  sectionName: string;
  lectureName: string;
  scriptText: string;
  timingData: Array<{
    slideNumber?: number;
    type: string;
    title: string;
    startTime: string;
    endTime: string;
    durationSeconds: number;
  }>;
  rawAudioKey?: string;
  masteredAudioKey?: string;
  masterFormat?: 'wav' | 'mp3';
}

// ---------------------------------------------------------------------------
// Generate export package
// ---------------------------------------------------------------------------

export function buildExportPackage(
  project: CourseProjectData,
  glossary: PronunciationGlossaryEntry[],
): CourseExportPackage {
  const statistics = computeCourseStatistics(project);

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
    totalSlides: statistics.totalSlides,
    totalDurationSeconds: statistics.totalNarrationSeconds,
    createdAt: project.createdAt,
    generatedAt: new Date().toISOString(),
  };

  const productionReport = buildProductionReport(project, glossary);

  const lectures: LectureExportEntry[] = [];
  let sectionIndex = 0;

  for (const section of project.sections) {
    sectionIndex++;
    let lectureIndex = 0;

    for (const entry of section.lectures) {
      lectureIndex++;

      lectures.push({
        sectionName: `Section-${String(sectionIndex).padStart(2, '0')}`,
        lectureName: `Lecture-${String(lectureIndex).padStart(2, '0')}`,
        scriptText: entry.lecture.rawScript,
        timingData: (entry.lecture.timingReport ?? []).map((t) => ({
          slideNumber: t.slideNumber,
          type: t.type,
          title: t.title,
          startTime: t.startTimeFormatted,
          endTime: t.endTimeFormatted,
          durationSeconds: t.durationSeconds,
        })),
        rawAudioKey: entry.lecture.assembledAudioUrl,
        masteredAudioKey: entry.lecture.masteredAudioUrl,
        masterFormat: 'wav',
      });
    }
  }

  // Generate safe directory name
  const directoryName = project.name
    .replace(/[^a-zA-Z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .toLowerCase()
    .slice(0, 60);

  return {
    directoryName,
    manifest,
    productionReport,
    glossary,
    lectures,
    statistics,
  };
}

// ---------------------------------------------------------------------------
// Directory structure
// ---------------------------------------------------------------------------

export interface ExportDirectoryEntry {
  path: string;
  content: string | null;
  type: 'json' | 'text' | 'audio-ref';
  /** Reference to a storage key for audio files. */
  audioKey?: string;
}

/**
 * Build the file tree for a course export package.
 */
export function buildExportFileTree(pkg: CourseExportPackage): ExportDirectoryEntry[] {
  const entries: ExportDirectoryEntry[] = [];
  const root = pkg.directoryName;

  // Course manifest
  entries.push({
    path: `${root}/course-manifest.json`,
    content: JSON.stringify(pkg.manifest, null, 2),
    type: 'json',
  });

  // Production report
  entries.push({
    path: `${root}/reports/production-report.json`,
    content: JSON.stringify(pkg.productionReport, null, 2),
    type: 'json',
  });

  // Errors report (if any)
  if (pkg.productionReport.errors.length > 0) {
    entries.push({
      path: `${root}/reports/errors.json`,
      content: JSON.stringify(pkg.productionReport.errors, null, 2),
      type: 'json',
    });
  }

  // Pronunciation glossary
  if (pkg.glossary.length > 0) {
    entries.push({
      path: `${root}/pronunciation-glossary.json`,
      content: JSON.stringify(pkg.glossary, null, 2),
      type: 'json',
    });
  }

  // Section/lecture structure
  let sectionIndex = 0;
  const sections = pkg.manifest.sections;

  for (const section of sections) {
    sectionIndex++;
    const sectionDir = `${root}/Section-${String(sectionIndex).padStart(2, '0')}`;

    // Section info
    entries.push({
      path: `${sectionDir}/section-info.json`,
      content: JSON.stringify(
        { id: section.id, title: section.title, lectureCount: section.lectures.length },
        null,
        2,
      ),
      type: 'json',
    });

    let lectureIndex = 0;
    for (const lecture of section.lectures) {
      lectureIndex++;
      const lectureDir = `${sectionDir}/Lecture-${String(lectureIndex).padStart(2, '0')}`;

      // Find matching export entry
      const exportEntry = pkg.lectures.find(
        (e) =>
          e.sectionName === `Section-${String(sectionIndex).padStart(2, '0')}` &&
          e.lectureName === `Lecture-${String(lectureIndex).padStart(2, '0')}`,
      );

      // Script
      if (exportEntry) {
        entries.push({
          path: `${lectureDir}/script.md`,
          content: exportEntry.scriptText,
          type: 'text',
        });
      }

      // Timing report
      if (exportEntry && exportEntry.timingData.length > 0) {
        entries.push({
          path: `${lectureDir}/timing.json`,
          content: JSON.stringify(exportEntry.timingData, null, 2),
          type: 'json',
        });
      }

      // Audio references
      if (exportEntry?.rawAudioKey) {
        entries.push({
          path: `${lectureDir}/lecture-raw.wav`,
          content: null,
          type: 'audio-ref',
          audioKey: exportEntry.rawAudioKey,
        });
      }

      if (exportEntry?.masteredAudioKey) {
        entries.push({
          path: `${lectureDir}/lecture-master.wav`,
          content: null,
          type: 'audio-ref',
          audioKey: exportEntry.masteredAudioKey,
        });

        entries.push({
          path: `${lectureDir}/lecture-master.mp3`,
          content: null,
          type: 'audio-ref',
          audioKey: exportEntry.masteredAudioKey,
        });
      }

      // Slides directory
      entries.push({
        path: `${lectureDir}/slides/`,
        content: null,
        type: 'json',
      });
    }
  }

  return entries;
}
