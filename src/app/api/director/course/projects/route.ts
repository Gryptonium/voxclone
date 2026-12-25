/**
 * Course Project API routes
 *
 * CRUD for course projects, sections, lectures, bulk import,
 * analysis, generation, mastering, export, backup/restore, search.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import {
  createCourseProject,
  createSection,
  computeLectureStatus,
  computeCourseStatistics,
  buildProductionQueue,
  searchCourse,
  applyInvalidation,
  computeInvalidationScope,
} from '@/lib/director/course-project';
import type {
  CourseProjectData,
  CourseLectureEntry,
} from '@/lib/director/course-project';
import {
  saveCourseProject,
  loadCourseProject,
  listCourseProjects,
  deleteCourseProject,
  loadGlossary,
  saveGlossary,
  addToGlossary,
  loadQueue,
  saveQueue,
  createBackup,
  restoreFromBackup,
  listBackups,
  loadMetrics,
} from '@/lib/director/course-persistence';
import { getRunner } from '@/lib/director/course-runner';
import { buildExportPackage, buildExportFileTree } from '@/lib/director/course-export';
import { createCourseLecture, reparseLectureScript } from '@/lib/director/course-parser';
import { parseImportFilename, organizeImports } from '@/lib/director/course-persistence';
import type { PronunciationGlossaryEntry } from '@/lib/director/course-project';
import { nodeOnlyResponse } from '@/lib/api';

// ---------------------------------------------------------------------------
// GET /api/director/course — list all course projects
// ---------------------------------------------------------------------------
export async function GET(req: NextRequest) {
  const hosted = nodeOnlyResponse('Courses');
  if (hosted) return hosted;
  const user = await requireUser();
  const url = new URL(req.url);

  const courseId = url.searchParams.get('id');
  const action = url.searchParams.get('action');

  // Single course
  if (courseId) {
    const project = await loadCourseProject(courseId);
    if (!project) {
      return NextResponse.json({ error: 'Course not found' }, { status: 404 });
    }

    // Attach computed data
    const stats = computeCourseStatistics(project);
    const glossary = await loadGlossary(courseId);
    const queue = await loadQueue(courseId);
    const metrics = await loadMetrics(courseId);

    return NextResponse.json({
      project,
      statistics: stats,
      glossary,
      queue,
      metrics,
    });
  }

  // Search
  if (action === 'search') {
    const query = url.searchParams.get('q') ?? '';
    const searchCourseId = url.searchParams.get('courseId');
    if (!searchCourseId || !query) {
      return NextResponse.json({ results: [] });
    }
    const project = await loadCourseProject(searchCourseId);
    if (!project) {
      return NextResponse.json({ results: [] });
    }
    const results = searchCourse(project, query);
    return NextResponse.json({ results });
  }

  // List all
  const projects = await listCourseProjects();
  const summaries = projects.map((p) => ({
    ...p,
    statistics: computeCourseStatistics(p),
  }));
  return NextResponse.json({ projects: summaries });
}

// ---------------------------------------------------------------------------
// POST /api/director/course — create, update, import, analyze, generate, etc.
// ---------------------------------------------------------------------------
export async function POST(req: NextRequest) {
  const hosted = nodeOnlyResponse('Courses');
  if (hosted) return hosted;
  const user = await requireUser();
  const body = await req.json();
  const { action } = body;

  // ---- Create course project ----
  if (action === 'create') {
    const project = createCourseProject({
      name: body.name ?? 'Untitled Course',
      description: body.description,
      defaults: body.defaults,
    });
    await saveCourseProject(project);
    return NextResponse.json({ project });
  }

  // ---- Add section ----
  if (action === 'add-section') {
    const project = await loadCourseProject(body.courseId);
    if (!project) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    const section = createSection({
      title: body.title ?? `Section ${project.sections.length + 1}`,
      order: project.sections.length + 1,
    });
    project.sections.push(section);
    await saveCourseProject(project);
    return NextResponse.json({ section, project });
  }

  // ---- Add lecture to section ----
  if (action === 'add-lecture') {
    const project = await loadCourseProject(body.courseId);
    if (!project) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    const section = project.sections.find((s) => s.id === body.sectionId);
    if (!section) return NextResponse.json({ error: 'Section not found' }, { status: 404 });

    const lecture = createCourseLecture({
      rawScript: body.script ?? '',
      course: project.name,
      section: section.title,
      lecture: body.title ?? `Lecture ${section.lectures.length + 1}`,
      deliveryInstructions: body.deliveryInstructions ?? project.defaults.deliveryInstructions,
      directorPresetId: body.directorPresetId ?? project.defaults.directorPresetId,
      voiceId: body.voiceId ?? project.defaults.voiceId,
    });

    const entry: CourseLectureEntry = {
      id: lecture.id,
      order: section.lectures.length + 1,
      title: lecture.lecture,
      sectionId: section.id,
      lecture,
      status: 'draft',
      overrides: body.overrides,
    };

    section.lectures.push(entry);
    project.status = 'in-progress';
    await saveCourseProject(project);
    return NextResponse.json({ entry, project });
  }

  // ---- Update lecture script ----
  if (action === 'update-script') {
    const project = await loadCourseProject(body.courseId);
    if (!project) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    for (const section of project.sections) {
      const entry = section.lectures.find((l) => l.id === body.lectureId);
      if (entry) {
        entry.lecture = reparseLectureScript(entry.lecture, body.script);
        entry.status = 'modified';
        await saveCourseProject(project);
        return NextResponse.json({ entry, project });
      }
    }
    return NextResponse.json({ error: 'Lecture not found' }, { status: 404 });
  }

  // ---- Bulk import scripts ----
  if (action === 'bulk-import') {
    const project = await loadCourseProject(body.courseId);
    if (!project) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    const files: Array<{ filename: string; content: string }> = body.files ?? [];
    const imported: Array<{
      sectionTitle: string;
      lectureTitle: string;
      lectureId: string;
    }> = [];

    for (const file of files) {
      const parsed = parseImportFilename(file.filename);
      const sectionTitle = parsed
        ? `Section ${String(parsed.sectionNum).padStart(2, '0')}`
        : body.defaultSection ?? `Section 1`;
      const lectureTitle = parsed?.title ?? file.filename.replace(/\.\w+$/, '');

      // Find or create section
      let section = project.sections.find((s) => s.title === sectionTitle);
      if (!section) {
        section = createSection({
          title: sectionTitle,
          order: project.sections.length + 1,
        });
        project.sections.push(section);
      }

      const lecture = createCourseLecture({
        rawScript: file.content,
        course: project.name,
        section: section.title,
        lecture: lectureTitle,
        deliveryInstructions: project.defaults.deliveryInstructions,
        directorPresetId: project.defaults.directorPresetId,
        voiceId: project.defaults.voiceId,
      });

      const entry: CourseLectureEntry = {
        id: lecture.id,
        order: section.lectures.length + 1,
        title: lectureTitle,
        sectionId: section.id,
        lecture,
        status: 'draft',
      };

      section.lectures.push(entry);
      imported.push({
        sectionTitle,
        lectureTitle,
        lectureId: entry.id,
      });
    }

    project.status = 'in-progress';
    await saveCourseProject(project);
    return NextResponse.json({ imported, project });
  }

  // ---- Update course defaults ----
  if (action === 'update-defaults') {
    const project = await loadCourseProject(body.courseId);
    if (!project) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    if (body.defaults) {
      // Check for voice change → invalidate all
      if (body.defaults.voiceId && body.defaults.voiceId !== project.defaults.voiceId) {
        for (const section of project.sections) {
          for (const entry of section.lectures) {
            const scope = computeInvalidationScope('voice');
            Object.assign(entry, applyInvalidation(entry, scope));
          }
        }
      }

      // Check for mastering change → invalidate mastered only
      if (
        body.defaults.masteringPreset &&
        body.defaults.masteringPreset !== project.defaults.masteringPreset
      ) {
        for (const section of project.sections) {
          for (const entry of section.lectures) {
            const scope = computeInvalidationScope('mastering');
            Object.assign(entry, applyInvalidation(entry, scope));
          }
        }
      }

      // Check for director change → invalidate generation
      if (
        body.defaults.directorPresetId &&
        body.defaults.directorPresetId !== project.defaults.directorPresetId
      ) {
        for (const section of project.sections) {
          for (const entry of section.lectures) {
            const scope = computeInvalidationScope('director');
            Object.assign(entry, applyInvalidation(entry, scope));
          }
        }
      }

      project.defaults = { ...project.defaults, ...body.defaults };
    }

    if (body.voiceLocked !== undefined) project.voiceLocked = body.voiceLocked;
    if (body.masteringLocked !== undefined) project.masteringLocked = body.masteringLocked;
    if (body.name) project.name = body.name;
    if (body.description !== undefined) project.description = body.description;

    await saveCourseProject(project);
    return NextResponse.json({ project });
  }

  // ---- Build production queue ----
  if (action === 'build-queue') {
    const project = await loadCourseProject(body.courseId);
    if (!project) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    const allEntries: CourseLectureEntry[] = [];
    for (const section of project.sections) {
      allEntries.push(...section.lectures);
    }

    const queue = buildProductionQueue(
      project.id,
      allEntries,
      body.mode ?? 'missing',
      body.selectedIds,
    );
    await saveQueue(queue);
    return NextResponse.json({ queue });
  }

  // ---- Run production ----
  if (action === 'run-production') {
    const runner = getRunner();
    const queue = await runner.run(
      body.courseId,
      {
        onProgress: (completed, total, elapsed) => {
          // Progress is tracked in the queue file
        },
      },
      // Generation, storage, and ledger accounting all attach to the
      // authenticated session user — never a pseudo-user.
      user.dbUser.id,
    );
    return NextResponse.json({ queue });
  }

  // ---- Pause production ----
  if (action === 'pause-production') {
    const runner = getRunner();
    await runner.pause(body.courseId);
    const queue = await loadQueue(body.courseId);
    return NextResponse.json({ queue });
  }

  // ---- Resume production ----
  if (action === 'resume-production') {
    const runner = getRunner();
    const queue = await runner.resume(body.courseId, undefined, user.dbUser.id);
    return NextResponse.json({ queue });
  }

  // ---- Cancel production ----
  if (action === 'cancel-production') {
    const runner = getRunner();
    await runner.cancel(body.courseId);
    const queue = await loadQueue(body.courseId);
    return NextResponse.json({ queue });
  }

  // ---- Add to pronunciation glossary ----
  if (action === 'add-glossary') {
    const glossary = await addToGlossary(body.courseId, {
      term: body.term,
      pronunciation: body.pronunciation,
      language: body.language ?? 'en-US',
      notes: body.notes,
      addedAt: new Date().toISOString(),
      source: body.source ?? 'user',
    });
    return NextResponse.json({ glossary });
  }

  // ---- Scan scripts for unknown terms ----
  if (action === 'scan-pronunciation') {
    const project = await loadCourseProject(body.courseId);
    if (!project) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    const glossary = await loadGlossary(body.courseId);
    const knownTerms = new Set(glossary.map((g) => g.term.toLowerCase()));
    const termCounts = new Map<string, number>();

    for (const section of project.sections) {
      for (const entry of section.lectures) {
        for (const block of entry.lecture.blocks ?? []) {
          // Find capitalized words, acronyms, technical terms
          const words = block.spokenText.split(/\s+/);
          for (const word of words) {
            const clean = word.replace(/[^a-zA-Z0-9]/g, '');
            if (!clean) continue;
            // Acronyms (all caps, 2+ chars)
            if (/^[A-Z]{2,}$/.test(clean)) {
              termCounts.set(clean, (termCounts.get(clean) ?? 0) + 1);
            }
            // Technical-looking terms (camelCase, mixed case)
            else if (/[A-Z]/.test(clean) && /[a-z]/.test(clean) && clean.length > 3) {
              termCounts.set(clean, (termCounts.get(clean) ?? 0) + 1);
            }
          }
        }
      }
    }

    const terms = Array.from(termCounts.entries())
      .map(([term, count]) => ({
        term,
        count,
        known: knownTerms.has(term.toLowerCase()),
      }))
      .sort((a, b) => b.count - a.count);

    return NextResponse.json({
      totalTerms: terms.length,
      known: terms.filter((t) => t.known).length,
      needReview: terms.filter((t) => !t.known).length,
      terms,
    });
  }

  // ---- Invalidation ----
  if (action === 'invalidate') {
    const project = await loadCourseProject(body.courseId);
    if (!project) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    const scope = computeInvalidationScope(body.changeType);

    if (body.lectureId) {
      for (const section of project.sections) {
        const entry = section.lectures.find((l) => l.id === body.lectureId);
        if (entry) {
          Object.assign(entry, applyInvalidation(entry, scope, body.blockId));
          break;
        }
      }
    } else {
      // Apply to all lectures
      for (const section of project.sections) {
        for (const entry of section.lectures) {
          Object.assign(entry, applyInvalidation(entry, scope));
        }
      }
    }

    await saveCourseProject(project);
    return NextResponse.json({ project });
  }

  // ---- Export course ----
  if (action === 'export') {
    const project = await loadCourseProject(body.courseId);
    if (!project) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    const glossary = await loadGlossary(body.courseId);
    const pkg = buildExportPackage(project, glossary);
    const fileTree = buildExportFileTree(pkg);

    return NextResponse.json({
      package: pkg,
      fileTree: fileTree.map((e) => ({
        path: e.path,
        type: e.type,
        hasContent: e.content !== null,
        audioKey: e.audioKey,
      })),
    });
  }

  // ---- Backup ----
  if (action === 'backup') {
    const backup = await createBackup(body.courseId);
    return NextResponse.json({ backup });
  }

  // ---- Restore ----
  if (action === 'restore') {
    const project = await restoreFromBackup(body.courseId, body.backupFileName);
    return NextResponse.json({ project });
  }

  // ---- List backups ----
  if (action === 'list-backups') {
    const backups = await listBackups(body.courseId);
    return NextResponse.json({ backups });
  }

  // ---- Delete course ----
  if (action === 'delete') {
    await deleteCourseProject(body.courseId);
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
}
