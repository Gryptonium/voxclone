/**
 * Unit tests for Course Project Management (Milestone 6)
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  createCourseProject,
  createSection,
  getEffectiveDefaults,
  computeLectureStatus,
  buildProductionQueue,
  computeInvalidationScope,
  applyInvalidation,
  computeCourseStatistics,
  estimateRemainingTime,
  buildProductionReport,
  searchCourse,
} from '../src/lib/director/course-project';
import type {
  CourseProjectData,
  CourseLectureEntry,
  CourseSection,
  LectureProductionStatus,
} from '../src/lib/director/course-project';
import {
  parseCourseScript,
  removeMarkers,
  createCourseLecture,
  reparseLectureScript,
  detectMarkdownSlideMarkers,
  convertMarkdownToMarkers,
} from '../src/lib/director/course-parser';
import {
  parseImportFilename,
  organizeImports,
} from '../src/lib/director/course-persistence';
import {
  buildExportPackage,
  buildExportFileTree,
} from '../src/lib/director/course-export';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeLectureEntry(overrides?: Partial<CourseLectureEntry>): CourseLectureEntry {
  const lecture = createCourseLecture({
    rawScript: '[SLIDE 1] Welcome to this lecture.\n[SLIDE 2] Let us begin.',
    course: 'Test Course',
    section: 'Section 1',
    lecture: 'Test Lecture',
  });
  return {
    id: lecture.id,
    order: 1,
    title: 'Test Lecture',
    sectionId: 'section-1',
    lecture,
    status: 'draft',
    ...overrides,
  };
}

function makeProject(overrides?: Partial<CourseProjectData>): CourseProjectData {
  return createCourseProject({ name: 'Test Course', ...overrides });
}

function makeSection(lectures?: CourseLectureEntry[]): CourseSection {
  return {
    id: `section-${Date.now()}`,
    order: 1,
    title: 'Section 1',
    lectures: lectures ?? [makeLectureEntry()],
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Course Project Creation', () => {
  it('creates a course project with defaults', () => {
    const project = createCourseProject({ name: 'AI in Cybersecurity' });
    expect(project.name).toBe('AI in Cybersecurity');
    expect(project.id).toMatch(/^course-/);
    expect(project.status).toBe('draft');
    expect(project.sections).toEqual([]);
    expect(project.defaults.analysisMode).toBe('auto');
    expect(project.defaults.masteringPreset).toBe('udemy-course');
  });

  it('creates a section', () => {
    const section = createSection({ title: 'Introduction', order: 1 });
    expect(section.title).toBe('Introduction');
    expect(section.order).toBe(1);
    expect(section.lectures).toEqual([]);
  });
});

describe('Course Defaults & Overrides', () => {
  it('returns course defaults when no overrides', () => {
    const project = makeProject();
    const entry = makeLectureEntry();
    const effective = getEffectiveDefaults(project, entry);
    expect(effective).toEqual(project.defaults);
  });

  it('merges lecture overrides', () => {
    const project = makeProject();
    const entry = makeLectureEntry({
      overrides: { masteringPreset: 'podcast', voiceId: 'custom-voice' },
    });
    const effective = getEffectiveDefaults(project, entry);
    expect(effective.masteringPreset).toBe('podcast');
    expect(effective.voiceId).toBe('custom-voice');
    expect(effective.analysisMode).toBe('auto'); // from course defaults
  });
});

describe('Lecture Status', () => {
  it('returns draft for empty blocks', () => {
    const entry = makeLectureEntry();
    entry.lecture.blocks = [];
    expect(computeLectureStatus(entry)).toBe('draft');
  });

  it('returns needs-generation for all pending blocks', () => {
    const entry = makeLectureEntry();
    expect(computeLectureStatus(entry)).toBe('needs-generation');
  });

  it('returns ready when all blocks are ready and mastered', () => {
    const entry = makeLectureEntry();
    entry.lecture.blocks = entry.lecture.blocks.map((b) => ({
      ...b,
      audioStatus: 'ready' as const,
    }));
    entry.lecture.masteredAudioUrl = '/mastered.wav';
    expect(computeLectureStatus(entry)).toBe('ready');
  });

  it('returns needs-mastering when blocks ready but no master', () => {
    const entry = makeLectureEntry();
    entry.lecture.blocks = entry.lecture.blocks.map((b) => ({
      ...b,
      audioStatus: 'ready' as const,
    }));
    expect(computeLectureStatus(entry)).toBe('needs-mastering');
  });

  it('returns error when all blocks have error', () => {
    const entry = makeLectureEntry();
    entry.lecture.blocks = entry.lecture.blocks.map((b) => ({
      ...b,
      audioStatus: 'error' as const,
    }));
    expect(computeLectureStatus(entry)).toBe('error');
  });

  it('returns modified when mixed ready and error', () => {
    const entry = makeLectureEntry();
    entry.lecture.blocks = [
      { ...entry.lecture.blocks[0], audioStatus: 'ready' },
      { ...entry.lecture.blocks[1], audioStatus: 'error' },
    ];
    const status = computeLectureStatus(entry);
    expect(status).toBe('modified');
  });
});

describe('Production Queue', () => {
  it('builds queue for all lectures', () => {
    const project = makeProject();
    project.sections = [makeSection([makeLectureEntry(), makeLectureEntry()])];
    const allEntries = project.sections[0].lectures;
    const queue = buildProductionQueue(project.id, allEntries, 'all');
    expect(queue.totalJobs).toBeGreaterThan(0);
    expect(queue.state).toBe('idle');
    expect(queue.courseId).toBe(project.id);
  });

  it('skips completed lectures in missing mode', () => {
    const entry = makeLectureEntry();
    entry.lecture.blocks = entry.lecture.blocks.map((b) => ({
      ...b,
      audioStatus: 'ready' as const,
      directorPlan: { segments: [], overall: {} } as any, // has analysis
    }));
    entry.lecture.masteredAudioUrl = '/mastered.wav';
    entry.status = 'ready';

    const queue = buildProductionQueue('course-1', [entry], 'missing');
    expect(queue.totalJobs).toBe(0);
  });

  it('includes only selected lectures in selected mode', () => {
    const entry1 = makeLectureEntry({ id: 'entry-1', title: 'L1' });
    const entry2 = makeLectureEntry({ id: 'entry-2', title: 'L2' });
    const queue = buildProductionQueue('course-1', [entry1, entry2], 'selected', ['entry-1']);
    const lectureIds = queue.jobs.map((j) => j.lectureId);
    expect(lectureIds.every((id) => id === 'entry-1')).toBe(true);
  });
});

describe('Invalidation', () => {
  it('computes scope for script change', () => {
    expect(computeInvalidationScope('script')).toBe('slides');
  });

  it('computes scope for voice change', () => {
    expect(computeInvalidationScope('voice')).toBe('all');
  });

  it('computes scope for mastering change', () => {
    expect(computeInvalidationScope('mastering')).toBe('mastering');
  });

  it('computes scope for director change', () => {
    expect(computeInvalidationScope('director')).toBe('generation');
  });

  it('invalidates specific block on script change', () => {
    const entry = makeLectureEntry();
    entry.lecture.blocks = entry.lecture.blocks.map((b) => ({
      ...b,
      audioStatus: 'ready' as const,
      audioKey: 'key.wav',
    }));

    const result = applyInvalidation(entry, 'slides', 1);
    const block1 = result.lecture.blocks.find((b) => b.id === 1);
    const block2 = result.lecture.blocks.find((b) => b.id === 2);

    expect(block1?.audioStatus).toBe('pending');
    expect(block1?.audioKey).toBeUndefined();
    expect(block2?.audioStatus).toBe('ready');
    expect(block2?.audioKey).toBe('key.wav');
  });

  it('invalidates all blocks on voice change', () => {
    const entry = makeLectureEntry();
    entry.lecture.blocks = entry.lecture.blocks.map((b) => ({
      ...b,
      audioStatus: 'ready' as const,
    }));

    const result = applyInvalidation(entry, 'all');
    expect(result.lecture.blocks.every((b) => b.audioStatus === 'pending')).toBe(true);
    expect(result.lecture.assembledAudioUrl).toBeUndefined();
    expect(result.lecture.masteredAudioUrl).toBeUndefined();
  });

  it('keeps raw audio on mastering invalidation', () => {
    const entry = makeLectureEntry();
    entry.lecture.assembledAudioUrl = '/raw.wav';
    entry.lecture.masteredAudioUrl = '/mastered.wav';

    const result = applyInvalidation(entry, 'mastering');
    expect(result.lecture.assembledAudioUrl).toBe('/raw.wav');
    expect(result.lecture.masteredAudioUrl).toBeUndefined();
  });
});

describe('Statistics', () => {
  it('computes course statistics', () => {
    const project = makeProject();
    const entry = makeLectureEntry();
    entry.lecture.blocks = entry.lecture.blocks.map((b) => ({
      ...b,
      audioStatus: 'ready' as const,
      durationSeconds: 10,
    }));
    entry.lecture.totalDurationSeconds = 20;

    project.sections = [makeSection([entry])];
    const stats = computeCourseStatistics(project);

    expect(stats.totalSections).toBe(1);
    expect(stats.totalLectures).toBe(1);
    expect(stats.totalSlides).toBe(2);
    expect(stats.generatedSlides).toBe(2);
    expect(stats.totalNarrationSeconds).toBe(20);
  });
});

describe('ETA Estimation', () => {
  it('returns undefined when no jobs completed', () => {
    expect(estimateRemainingTime(0, 10, 5000)).toBeUndefined();
  });

  it('estimates remaining time', () => {
    const eta = estimateRemainingTime(5, 10, 10000);
    expect(eta).toBe(10); // 5 done in 10s, 5 remaining → ~10s
  });
});

describe('Search', () => {
  it('finds matches in lecture titles', () => {
    const project = makeProject();
    const entry = makeLectureEntry();
    entry.title = 'AI Fundamentals';
    project.sections = [makeSection([entry])];

    const results = searchCourse(project, 'fundamentals');
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].matchType).toBe('title');
  });

  it('finds matches in block text', () => {
    const project = makeProject();
    const entry = makeLectureEntry();
    entry.lecture.rawScript = '[SLIDE 1] Artificial intelligence is transforming cybersecurity.';
    entry.lecture = reparseLectureScript(entry.lecture, entry.lecture.rawScript);
    project.sections = [makeSection([entry])];

    const results = searchCourse(project, 'cybersecurity');
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].matchType).toBe('text');
  });

  it('returns empty for no match', () => {
    const project = makeProject();
    project.sections = [makeSection()];
    const results = searchCourse(project, 'xyznonexistent');
    expect(results).toEqual([]);
  });
});

describe('Production Report', () => {
  it('builds a production report', () => {
    const project = makeProject();
    project.sections = [makeSection([makeLectureEntry()])];
    const report = buildProductionReport(project, []);
    expect(report.courseName).toBe('Test Course');
    expect(report.statistics.totalLectures).toBe(1);
    expect(report.errors).toEqual([]);
    expect(report.manifest.sections.length).toBe(1);
  });
});

describe('Export', () => {
  it('builds export package', () => {
    const project = makeProject();
    project.sections = [makeSection([makeLectureEntry()])];
    const pkg = buildExportPackage(project, []);
    expect(pkg.directoryName).toMatch(/test-course/);
    expect(pkg.manifest.course).toBe('Test Course');
    expect(pkg.lectures.length).toBe(1);
  });

  it('builds file tree', () => {
    const project = makeProject();
    project.sections = [makeSection([makeLectureEntry()])];
    const pkg = buildExportPackage(project, []);
    const tree = buildExportFileTree(pkg);
    expect(tree.some((e) => e.path.includes('course-manifest.json'))).toBe(true);
    expect(tree.some((e) => e.path.includes('production-report.json'))).toBe(true);
    expect(tree.some((e) => e.path.includes('script.md'))).toBe(true);
  });
});

describe('Script Parser (existing)', () => {
  it('parses slide markers', () => {
    const result = parseCourseScript('[SLIDE 1] Hello world.\n[SLIDE 2] Second slide.');
    expect(result.blocks.length).toBe(2);
    expect(result.totalSlides).toBe(2);
    expect(result.blocks[0].slideNumber).toBe(1);
    expect(result.blocks[1].slideNumber).toBe(2);
  });

  it('removes markers from spoken text', () => {
    const text = removeMarkers('[SLIDE 1] Hello world.');
    expect(text).toBe('Hello world.');
  });

  it('parses section markers', () => {
    const result = parseCourseScript('[INTRO] Welcome.\n[DEMO] Let me show you.');
    expect(result.blocks.length).toBe(2);
    expect(result.blocks[0].type).toBe('intro');
    expect(result.blocks[1].type).toBe('demo');
  });

  it('detects markdown slide markers', () => {
    expect(detectMarkdownSlideMarkers('## Slide 1\nHello')).toBe(true);
    expect(detectMarkdownSlideMarkers('Hello world')).toBe(false);
  });

  it('converts markdown to markers', () => {
    const result = convertMarkdownToMarkers('## Slide 1\nHello\n## Slide 2\nWorld');
    expect(result).toContain('[SLIDE 1]');
    expect(result).toContain('[SLIDE 2]');
  });
});

describe('Import Helpers', () => {
  it('parses structured filenames', () => {
    const result = parseImportFilename('01-02-introduction.md');
    expect(result).toEqual({
      sectionNum: 1,
      lectureNum: 2,
      title: 'Introduction',
    });
  });

  it('returns null for non-matching filenames', () => {
    expect(parseImportFilename('random-notes.txt')).toBeNull();
  });

  it('organizes imports by section', () => {
    const imports = [
      { sectionTitle: 'Section 1', lectureTitle: 'L1', script: 's1', filename: '01-01-l1.md' },
      { sectionTitle: 'Section 1', lectureTitle: 'L2', script: 's2', filename: '01-02-l2.md' },
      { sectionTitle: 'Section 2', lectureTitle: 'L3', script: 's3', filename: '02-01-l3.md' },
    ];
    const grouped = organizeImports(imports);
    expect(grouped.size).toBe(2);
    expect(grouped.get('Section 1')?.length).toBe(2);
    expect(grouped.get('Section 2')?.length).toBe(1);
  });
});

describe('Benchmark Script Parsing', () => {
  it('parses the Milestone 31 benchmark course script', () => {
    const script = `[SLIDE 1]
Welcome to this course on artificial intelligence and cybersecurity.
This course is designed to take you from understanding concepts
to actually applying them in real-world scenarios.

[SLIDE 2]
Before we begin, let me explain how this course is structured.
Each section builds on the previous one, creating a comprehensive
understanding of both AI fundamentals and cybersecurity principles.

[SLIDE 3]
The goal isn't simply to finish the course. The goal is to develop
skills you can confidently use in your professional career.`;

    const result = parseCourseScript(script);
    expect(result.blocks.length).toBe(3);
    expect(result.totalSlides).toBe(3);

    // Verify markers are removed from spoken text
    for (const block of result.blocks) {
      expect(block.spokenText).not.toMatch(/\[SLIDE \d+\]/);
    }
  });
});

describe('Reparse & Versioning', () => {
  it('preserves unchanged blocks', () => {
    const lecture = createCourseLecture({
      rawScript: '[SLIDE 1] Hello world.\n[SLIDE 2] Second slide.',
    });
    // Mark first block as generated
    lecture.blocks[0].audioStatus = 'ready';
    lecture.blocks[0].audioKey = 'key-1.wav';

    // Re-parse with same content
    const reparsed = reparseLectureScript(lecture, lecture.rawScript);
    expect(reparsed.blocks[0].audioStatus).toBe('ready');
    expect(reparsed.blocks[0].audioKey).toBe('key-1.wav');
  });

  it('marks modified blocks', () => {
    const lecture = createCourseLecture({
      rawScript: '[SLIDE 1] Hello world.\n[SLIDE 2] Second slide.',
    });
    lecture.blocks[0].audioStatus = 'ready';

    const reparsed = reparseLectureScript(
      lecture,
      '[SLIDE 1] Updated content.\n[SLIDE 2] Second slide.',
    );
    expect(reparsed.blocks[0].modified).toBe(true);
    expect(reparsed.blocks[0].audioStatus).toBe('pending');
    // Second block should be preserved
    expect(reparsed.blocks[1].audioStatus).toBe('pending'); // original was pending
  });
});
