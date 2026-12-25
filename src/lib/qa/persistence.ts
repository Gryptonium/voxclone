/**
 * VoxClone Quality Lab — Persistence
 *
 * Stores QA results as JSON files per course.
 * Supports caching via fingerprinting.
 */

import 'server-only';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AudioQAResult, QASettings, DEFAULT_QA_SETTINGS } from './types';
import { QA_RULES_VERSION } from './types';

// ---------------------------------------------------------------------------
// Storage paths
// ---------------------------------------------------------------------------

const QA_ROOT = join(process.cwd(), '.data', 'qa');

function courseQADir(courseId: string): string {
  return join(QA_ROOT, courseId);
}

function qaResultPath(courseId: string, assetId: string): string {
  return join(courseQADir(courseId), `${assetId}.json`);
}

function qaSettingsPath(courseId: string): string {
  return join(courseQADir(courseId), 'settings.json');
}

function qaCachePath(courseId: string, fingerprint: string): string {
  return join(courseQADir(courseId), 'cache', `${fingerprint}.json`);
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
// QA Result CRUD
// ---------------------------------------------------------------------------

export async function saveQAResult(courseId: string, result: AudioQAResult): Promise<void> {
  await writeJson(qaResultPath(courseId, result.assetId), result);
}

export async function loadQAResult(courseId: string, assetId: string): Promise<AudioQAResult | null> {
  return readJson<AudioQAResult>(qaResultPath(courseId, assetId));
}

export async function loadAllQAResults(courseId: string): Promise<AudioQAResult[]> {
  try {
    const dir = courseQADir(courseId);
    const files = await readdir(dir);
    const results: AudioQAResult[] = [];
    for (const file of files) {
      if (!file.endsWith('.json') || file === 'settings.json') continue;
      const result = await readJson<AudioQAResult>(join(dir, file));
      if (result) results.push(result);
    }
    return results.sort((a, b) => {
      // Sort: critical first, then warning, then info
      const severityOrder: Record<SortableStatus, number> = { critical: 0, review: 1, pass: 2, failed: 3, pending: 4 };
      return (severityOrder[resultStatus(a)] ?? 5) - (severityOrder[resultStatus(b)] ?? 5);
    });
  } catch {
    return [];
  }
}

type SortableStatus = 'critical' | 'review' | 'pass' | 'failed' | 'pending';

function resultStatus(r: AudioQAResult): SortableStatus {
  if (r.userDecision === 'accepted' || r.userDecision === 'false-positive') return 'pass';
  return r.status;
}

export async function deleteQAResult(courseId: string, assetId: string): Promise<void> {
  try {
    await rm(qaResultPath(courseId, assetId), { force: true });
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// QA Settings
// ---------------------------------------------------------------------------

export async function loadQASettings(courseId: string): Promise<QASettings> {
  const settings = await readJson<QASettings>(qaSettingsPath(courseId));
  return settings ?? {
    autoFastQA: true,
    deepQABeforeExport: true,
    checkPronunciation: true,
    checkClipping: true,
    checkSilence: true,
    strictness: 'normal',
  };
}

export async function saveQASettings(courseId: string, settings: QASettings): Promise<void> {
  await writeJson(qaSettingsPath(courseId), settings);
}

// ---------------------------------------------------------------------------
// QA Cache
// ---------------------------------------------------------------------------

export async function loadQACache(
  courseId: string,
  fingerprint: string,
): Promise<AudioQAResult | null> {
  return readJson<AudioQAResult>(qaCachePath(courseId, fingerprint));
}

export async function saveQACache(
  courseId: string,
  fingerprint: string,
  result: AudioQAResult,
): Promise<void> {
  await writeJson(qaCachePath(courseId, fingerprint), result);
}

// ---------------------------------------------------------------------------
// QA Report
// ---------------------------------------------------------------------------

export interface QAReport {
  courseId: string;
  generatedAt: string;
  totalAssets: number;
  passed: number;
  review: number;
  critical: number;
  failed: number;
  accepted: number;
  results: AudioQAResult[];
}

export async function generateQAReport(courseId: string): Promise<QAReport> {
  const results = await loadAllQAResults(courseId);

  let passed = 0;
  let review = 0;
  let critical = 0;
  let failed = 0;
  let accepted = 0;

  for (const r of results) {
    if (r.userDecision === 'accepted' || r.userDecision === 'false-positive') {
      accepted++;
    } else if (r.status === 'pass') {
      passed++;
    } else if (r.status === 'review') {
      const hasCritical = r.issues.some((i) => i.severity === 'critical');
      if (hasCritical) critical++;
      else review++;
    } else if (r.status === 'failed') {
      failed++;
    }
  }

  return {
    courseId,
    generatedAt: new Date().toISOString(),
    totalAssets: results.length,
    passed,
    review,
    critical,
    failed,
    accepted,
    results,
  };
}
