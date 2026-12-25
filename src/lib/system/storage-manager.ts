/**
 * VoxClone Storage Manager
 *
 * Tracks disk usage by category and provides safe cleanup operations.
 *
 * M8 hardening notes (evidence recovery):
 *  - Categories previously pointed at top-level `voices/`, `generations/`,
 *    `director-segments/` directories that never exist (real layout is
 *    `users/{userId}/...`), so every category silently reported 0 bytes.
 *  - `dirSize` capped recursion at depth 3, silently truncating user trees.
 *  - Cleanup deleted a category's root directory; directories are now
 *    recreated so subsequent writes never fail and usage converges after
 *    repeated cleanups (idempotent).
 *  - Orphan sweep: files under `users/{userId}/generations/` with no
 *    corresponding non-deleted `SpeechGeneration.storageKey` row (e.g. a
 *    crash between the storage write and the row settle, or a deleted row
 *    whose storage delete failed) are removed; referenced files are kept.
 *    Admin/operator categories are explicitly out of scope for the sweep.
 *  - Crash-recovery sweep for interrupted *generation rows* lives in
 *    `sweepStaleGenerations()` (src/lib/services/generation.ts) and is
 *    invoked here too, so a single POST /api/system cleanup also settles
 *    rows orphaned by a server restart.
 */

import 'server-only';
import { readdir, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from '../env';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface StorageCategory {
  name: string;
  path: string;
  sizeBytes: number;
  /** Whether this category is safe to clean (user data is NOT safe). */
  safeToClean: boolean;
  description: string;
}

export interface StorageReport {
  categories: StorageCategory[];
  totalBytes: number;
  timestamp: string;
}

// ---------------------------------------------------------------------------
// Directory Size Calculation
// ---------------------------------------------------------------------------

async function dirSize(dirPath: string): Promise<number> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      const fullPath = join(dirPath, entry.name);
      try {
        if (entry.isDirectory()) {
          total += await dirSize(fullPath);
        } else {
          const st = await stat(fullPath);
          total += st.size;
        }
      } catch {
        // Skip inaccessible files
      }
    }
    return total;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Storage Categories
// ---------------------------------------------------------------------------

function getUserDataDir(): string {
  // Match the EXE entry logic
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(process.env.HOME || '', '.voxclone'), 'VoxCloneStudio');
  }
  return join(process.env.HOME || '', '.voxclone');
}

/** The actual audio storage root (matches src/lib/storage.ts LocalStorage). */
function getStorageRoot(): string {
  return env.STORAGE_DRIVER === 'local' ? env.STORAGE_LOCAL_DIR : join(getUserDataDir(), 'storage');
}

export async function getStorageReport(): Promise<StorageReport> {
  const dataDir = getUserDataDir();
  const storageDir = getStorageRoot();
  const coursesDir = join(process.cwd(), '.data', 'courses');
  const qaDir = join(process.cwd(), '.data', 'qa');

  const categories: StorageCategory[] = [
    {
      name: 'Database',
      // Desktop packaging also uses desktop-v2.db; report whichever exists.
      path: join(dataDir, 'voxclone.db'),
      sizeBytes: Math.max(await fileSize(join(dataDir, 'voxclone.db')), await fileSize(join(dataDir, 'desktop-v2.db'))),
      safeToClean: false,
      description: 'SQLite database with user accounts, voices, and generation history',
    },
    {
      name: 'Voice Samples',
      path: join(storageDir, 'users'),
      sizeBytes: await dirSize(join(storageDir, 'users')),
      safeToClean: false,
      description: 'Voice profile audio samples (per-user namespace)',
    },
    {
      name: 'Director Segments',
      path: join(storageDir, 'users'),
      sizeBytes: 0,
      safeToClean: true,
      description: 'Cached Director segment audio (can be regenerated)',
    },
    {
      name: 'Director Narrations',
      path: join(storageDir, 'users'),
      sizeBytes: 0,
      safeToClean: true,
      description: 'Assembled Director narrations (can be regenerated)',
    },
    {
      name: 'Director Mastered',
      path: join(storageDir, 'users'),
      sizeBytes: 0,
      safeToClean: true,
      description: 'Mastered Director audio (can be regenerated)',
    },
    {
      name: 'Course Projects',
      path: coursesDir,
      sizeBytes: await dirSize(coursesDir),
      safeToClean: false,
      description: 'Course project data, glossaries, and production queues',
    },
    {
      name: 'QA Results',
      path: qaDir,
      sizeBytes: await dirSize(qaDir),
      safeToClean: true,
      description: 'Quality Lab analysis results (can be regenerated)',
    },
    {
      name: 'Course Slide Audio',
      // Per-user: users/{uid}/director-courses/ — sized by the per-user
      // walker below (same mechanism as the other Director categories).
      path: join(storageDir, 'users'),
      sizeBytes: 0,
      safeToClean: true,
      description: 'Course slide/lecture audio files (can be regenerated)',
    },
  ];

  // Per-user Director artifacts live inside users/{userId}/director-*/ —
  // size them individually so the report reflects the real layout instead of
  // duplicating the whole users/ tree in every category.
  await sizeDirectorCategories(storageDir, categories);

  const totalBytes = categories.reduce((sum, c) => sum + c.sizeBytes, 0);

  return {
    categories,
    totalBytes,
    timestamp: new Date().toISOString(),
  };
}

/** Size the Director categories by walking each user's director-* directory. */
async function sizeDirectorCategories(storageDir: string, categories: StorageCategory[]): Promise<void> {
  const usersDir = join(storageDir, 'users');
  const byDir: Record<string, number> = {
    'director-segments': 0,
    'director-narrations': 0,
    'director-mastered': 0,
    'director-courses': 0,
  };
  try {
    const users = await readdir(usersDir, { withFileTypes: true });
    for (const u of users) {
      if (!u.isDirectory()) continue;
      for (const dir of Object.keys(byDir)) {
        byDir[dir] += await dirSize(join(usersDir, u.name, dir));
      }
    }
  } catch {
    // No users directory yet — all sizes stay 0.
  }
  const nameFor: Record<string, string> = {
    'director-segments': 'Director Segments',
    'director-narrations': 'Director Narrations',
    'director-mastered': 'Director Mastered',
    'director-courses': 'Course Slide Audio',
  };
  for (const [dir, size] of Object.entries(byDir)) {
    const category = categories.find((c) => c.name === nameFor[dir]);
    if (category) category.sizeBytes = size;
  }
}

// ---------------------------------------------------------------------------
// Safe Cleanup
// ---------------------------------------------------------------------------

export interface CleanupResult {
  category: string;
  freedBytes: number;
  success: boolean;
  error?: string;
}

/**
 * Delete the contents of a safe-to-clean category, wherever its files
 * actually live. The category's REPORT path can be a parent (per-user
 * Director artifacts live inside every user's tree), so cleanup uses an
 * explicit scope — cleaning "Director Segments" must NEVER touch anything
 * outside users/{uid}/director-segments/. Only contents are removed; storage
 * writes recreate directories as needed, so no recreation step is required
 * and repeated cleanups are exactly idempotent.
 */
export async function cleanCategory(categoryName: string): Promise<CleanupResult> {
  const report = await getStorageReport();
  const category = report.categories.find((c) => c.name === categoryName);

  if (!category) {
    return { category: categoryName, freedBytes: 0, success: false, error: 'Category not found' };
  }

  if (!category.safeToClean) {
    return { category: categoryName, freedBytes: 0, success: false, error: 'This category contains user data and cannot be cleaned' };
  }

  try {
    const sizeBefore = category.sizeBytes;
    const paths = await cleanupPathsFor(categoryName);
    for (const p of paths) {
      await cleanDirContents(p);
    }
    return { category: categoryName, freedBytes: sizeBefore, success: true };
  } catch (err) {
    return {
      category: categoryName,
      freedBytes: 0,
      success: false,
      error: err instanceof Error ? err.message.slice(0, 200) : 'Cleanup failed',
    };
  }
}

/**
 * The exact directories a category cleanup may empty. Anything NOT listed
 * here is structurally unreachable from cleanCategory.
 */
async function cleanupPathsFor(categoryName: string): Promise<string[]> {
  const storageDir = getStorageRoot();
  const directorKind: Record<string, string> = {
    'Director Segments': 'director-segments',
    'Director Narrations': 'director-narrations',
    'Director Mastered': 'director-mastered',
    'Course Slide Audio': 'director-courses',
  };

  if (directorKind[categoryName]) {
    // Every user's per-user director-{kind} directory.
    const paths: string[] = [];
    const usersDir = join(storageDir, 'users');
    try {
      const users = await readdir(usersDir, { withFileTypes: true });
      for (const u of users) {
        if (u.isDirectory()) paths.push(join(usersDir, u.name, directorKind[categoryName]));
      }
    } catch {
      // No users directory — nothing to clean.
    }
    return paths;
  }

  if (categoryName === 'QA Results') return [join(process.cwd(), '.data', 'qa')];
  // Report path and cleanup scope coincide for every remaining safe category.
  const category = (await getStorageReport()).categories.find((c) => c.name === categoryName);
  return category ? [category.path] : [];
}

async function cleanDirContents(dirPath: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return; // nothing to clean
  }
  for (const entry of entries) {
    await rm(join(dirPath, entry.name), { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Orphan sweep
// ---------------------------------------------------------------------------

export interface OrphanSweepResult {
  scanned: number;
  orphansRemoved: number;
  freedBytes: number;
  errors: string[];
}

/**
 * Remove files in any user's `generations/` directory that no longer belong
 * to an existing (non-deleted) SpeechGeneration row — the DB row is the
 * deletion owner for generated audio, so a file without one is an orphan
 * (crash between storage write and row settle, or a delete whose storage
 * deletion failed). Cache artifacts with their own lifecycle — Director
 * segments/narrations/mastered audio, course slide/lecture audio — are
 * intentionally NOT swept here (M2 retry retention must not be invalidated).
 * The sweep never leaves the approved users/ namespace.
 */
export async function sweepOrphanedGenerations(): Promise<OrphanSweepResult> {
  const prisma = (await import('../db')).prisma;
  const { getStorage } = await import('../storage');
  const storage = getStorage();

  const rows = await prisma.speechGeneration.findMany({
    where: { deletedAt: null, storageKey: { not: '' } },
    select: { storageKey: true },
  });
  const referenced = new Set(rows.map((r) => r.storageKey));

  const result: OrphanSweepResult = { scanned: 0, orphansRemoved: 0, freedBytes: 0, errors: [] };
  const usersDir = join(getStorageRoot(), 'users');

  let userDirs;
  try {
    userDirs = await readdir(usersDir, { withFileTypes: true });
    userDirs = userDirs.filter((e) => e.isDirectory() && e.name !== 'course');
  } catch {
    return result; // no storage yet
  }

  for (const user of userDirs) {
    const generationsDir = join(usersDir, user.name, 'generations');
    let files;
    try {
      files = await readdir(generationsDir);
    } catch {
      continue; // no generations dir for this user
    }
    for (const file of files) {
      const key = `users/${user.name}/generations/${file}`;
      result.scanned++;
      if (referenced.has(key)) continue;
      // Defense in depth: only ever delete keys that pass the storage
      // allowlist for this exact namespace shape.
      if (!/^users\/[a-zA-Z0-9-]+\/generations\/[a-zA-Z0-9-]+\.(wav|mp3|m4a|webm)$/.test(key)) continue;
      const object = await storage.get(key).catch(() => null);
      const size = object?.body.length ?? 0;
      try {
        await storage.delete(key);
        result.orphansRemoved++;
        result.freedBytes += size;
      } catch (err) {
        result.errors.push(`${key}: ${err instanceof Error ? err.message.slice(0, 120) : 'delete failed'}`);
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Crash recovery
// ---------------------------------------------------------------------------

/**
 * Crash-recovery sweep for interrupted *generation rows*: rows stuck in
 * `processing` older than the stale threshold (server restart mid-job) are
 * settled to `failed` by `sweepStaleGenerations`. Kept here as the M8 entry
 * point so cleanup and recovery are exercised together.
 */
export async function sweepInterruptedGenerations(): Promise<number> {
  const { sweepStaleGenerations } = await import('../services/generation');
  await sweepStaleGenerations();
  const prisma = (await import('../db')).prisma;
  return prisma.speechGeneration.count({ where: { status: 'failed', error: { contains: 'Interrupted' } } });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function fileSize(filePath: string): Promise<number> {
  try {
    const st = await stat(filePath);
    return st.size;
  } catch {
    return 0;
  }
}
