/**
 * VoxClone Director — Course Project Persistence
 *
 * Stores course projects, pronunciation glossaries, and production queues
 * as JSON files in the local filesystem.
 */

import 'server-only';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  CourseProjectData,
  PronunciationGlossaryEntry,
  ProductionQueue,
  ProductionMetrics,
  BackupData,
} from './course-project';

// ---------------------------------------------------------------------------
// Storage paths
// ---------------------------------------------------------------------------

// NOTE: course projects on disk are NOT user-scoped (no owner field) — any
// authenticated user may read/modify any course. Acceptable for the
// single-operator local deployment; do not treat this path as an
// access-control boundary.
const COURSE_ROOT = join(process.cwd(), '.data', 'courses');

function projectPath(courseId: string): string {
  return join(COURSE_ROOT, courseId, 'project.json');
}

function glossaryPath(courseId: string): string {
  return join(COURSE_ROOT, courseId, 'glossary.json');
}

function queuePath(courseId: string): string {
  return join(COURSE_ROOT, courseId, 'queue.json');
}

function metricsPath(courseId: string): string {
  return join(COURSE_ROOT, courseId, 'metrics.json');
}

function backupDir(courseId: string): string {
  return join(COURSE_ROOT, courseId, 'backups');
}

async function ensureDir(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
}

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function writeJson<T>(filePath: string, data: T): Promise<void> {
  await ensureDir(filePath);
  await writeFile(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

// ---------------------------------------------------------------------------
// Course project CRUD
// ---------------------------------------------------------------------------

export async function saveCourseProject(project: CourseProjectData): Promise<void> {
  project.updatedAt = new Date().toISOString();
  await writeJson(projectPath(project.id), project);
}

export async function loadCourseProject(courseId: string): Promise<CourseProjectData | null> {
  return readJson<CourseProjectData>(projectPath(courseId));
}

export async function listCourseProjects(): Promise<CourseProjectData[]> {
  try {
    const entries = await readdir(COURSE_ROOT, { withFileTypes: true });
    const projects: CourseProjectData[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const project = await readJson<CourseProjectData>(
        join(COURSE_ROOT, entry.name, 'project.json'),
      );
      if (project) projects.push(project);
    }
    return projects.sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
  } catch {
    return [];
  }
}

export async function deleteCourseProject(courseId: string): Promise<void> {
  const dir = join(COURSE_ROOT, courseId);
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Pronunciation glossary
// ---------------------------------------------------------------------------

export async function loadGlossary(
  courseId: string,
): Promise<PronunciationGlossaryEntry[]> {
  return (await readJson<PronunciationGlossaryEntry[]>(glossaryPath(courseId))) ?? [];
}

export async function saveGlossary(
  courseId: string,
  entries: PronunciationGlossaryEntry[],
): Promise<void> {
  await writeJson(glossaryPath(courseId), entries);
}

export async function addToGlossary(
  courseId: string,
  entry: PronunciationGlossaryEntry,
): Promise<PronunciationGlossaryEntry[]> {
  const glossary = await loadGlossary(courseId);
  const existing = glossary.findIndex(
    (g) => g.term.toLowerCase() === entry.term.toLowerCase(),
  );
  if (existing >= 0) {
    glossary[existing] = entry;
  } else {
    glossary.push(entry);
  }
  await saveGlossary(courseId, glossary);
  return glossary;
}

// ---------------------------------------------------------------------------
// Production queue persistence
// ---------------------------------------------------------------------------

export async function saveQueue(queue: ProductionQueue): Promise<void> {
  await writeJson(queuePath(queue.courseId), queue);
}

export async function loadQueue(courseId: string): Promise<ProductionQueue | null> {
  return readJson<ProductionQueue>(queuePath(courseId));
}

export async function clearQueue(courseId: string): Promise<void> {
  const path = queuePath(courseId);
  try {
    await rm(path, { force: true });
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Production metrics
// ---------------------------------------------------------------------------

export async function loadMetrics(courseId: string): Promise<ProductionMetrics | null> {
  return readJson<ProductionMetrics>(metricsPath(courseId));
}

export async function saveMetrics(
  courseId: string,
  metrics: ProductionMetrics,
): Promise<void> {
  await writeJson(metricsPath(courseId), metrics);
}

// ---------------------------------------------------------------------------
// Backup / Restore
// ---------------------------------------------------------------------------

export async function createBackup(courseId: string): Promise<BackupData> {
  const project = await loadCourseProject(courseId);
  if (!project) throw new Error(`Course ${courseId} not found`);

  const glossary = await loadGlossary(courseId);
  const queue = await loadQueue(courseId);
  const metrics = await loadMetrics(courseId);

  const { computeCourseStatistics } = await import('./course-project');
  const backup: BackupData = {
    version: 1,
    exportedAt: new Date().toISOString(),
    project,
    pronunciationGlossary: glossary,
    queueState: queue ?? undefined,
    statistics: computeCourseStatistics(project),
  };

  const backupFileName = `backup-${Date.now()}.json`;
  const backupFilePath = join(backupDir(courseId), backupFileName);
  await writeJson(backupFilePath, backup);

  return backup;
}

export async function listBackups(courseId: string): Promise<string[]> {
  const dir = backupDir(courseId);
  try {
    const files = await readdir(dir);
    return files.filter((f) => f.endsWith('.json')).sort().reverse();
  } catch {
    return [];
  }
}

export async function restoreFromBackup(
  courseId: string,
  backupFileName: string,
): Promise<CourseProjectData> {
  const backupFilePath = join(backupDir(courseId), backupFileName);
  const backup = await readJson<BackupData>(backupFilePath);
  if (!backup) throw new Error(`Backup ${backupFileName} not found`);

  // Restore project
  await saveCourseProject(backup.project);

  // Restore glossary
  if (backup.pronunciationGlossary.length > 0) {
    await saveGlossary(courseId, backup.pronunciationGlossary);
  }

  // Restore queue if present
  if (backup.queueState) {
    await saveQueue(backup.queueState);
  }

  return backup.project;
}

// ---------------------------------------------------------------------------
// Batch import helpers
// ---------------------------------------------------------------------------

export interface ImportedLecture {
  sectionTitle: string;
  lectureTitle: string;
  script: string;
  filename: string;
}

/**
 * Parse structured filenames like:
 *   01-01-introduction.md
 *   02-03-cybersecurity-basics.txt
 * into section/lecture structure.
 */
export function parseImportFilename(
  filename: string,
): { sectionNum: number; lectureNum: number; title: string } | null {
  const match = filename.match(/^(\d+)-(\d+)[-_](.+)\.(md|txt)$/i);
  if (!match) return null;
  return {
    sectionNum: parseInt(match[1], 10),
    lectureNum: parseInt(match[2], 10),
    title: match[3]
      .replace(/[-_]/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase()),
  };
}

/**
 * Organize imported lectures into sections and add to a course project.
 */
export function organizeImports(
  imports: ImportedLecture[],
): Map<string, ImportedLecture[]> {
  const bySection = new Map<string, ImportedLecture[]>();
  for (const imp of imports) {
    const existing = bySection.get(imp.sectionTitle) ?? [];
    existing.push(imp);
    bySection.set(imp.sectionTitle, existing);
  }
  return bySection;
}
