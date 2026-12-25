import 'server-only';
import { readFileSync } from 'node:fs';
import { env } from './env';
import { log } from './errors';
import { prisma } from './db';
import { DEFAULT_PRONUNCIATION_OVERRIDES, type PronunciationDictionary } from './pronunciation';

let cachedBase: PronunciationDictionary | null = null;

/**
 * The operator-level base dictionary (built-in defaults + VOCLONE_PRONUNCIATION_FILE
 * overlay). Exported so the API can surface exactly what generation merges
 * user overrides on top of. Cached per process.
 */
export function getBasePronunciationDictionary(): PronunciationDictionary {
  if (!cachedBase) {
    let merged: PronunciationDictionary = { ...DEFAULT_PRONUNCIATION_OVERRIDES };
    const path = env.VOCLONE_PRONUNCIATION_FILE.trim();
    if (path) {
      try {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          merged = { ...merged, ...(parsed as Record<string, string>) };
          log('info', 'custom pronunciation dictionary loaded', { path, entries: Object.keys(parsed).length });
        } else {
          log('warn', 'custom pronunciation dictionary is not a JSON object; ignoring', { path });
        }
      } catch (err) {
        log('warn', 'could not load custom pronunciation dictionary; using defaults', {
          path,
          message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        });
      }
    }
    cachedBase = merged;
  }
  return cachedBase;
}

/**
 * Load the effective pronunciation dictionary for a user:
 *
 *   built-in defaults  ← custom JSON overlay (VOCLONE_PRONUNCIATION_FILE,
 *                        operator-level, cached per process)
 *                        ← the user's own overrides (per-user, from the DB)
 *
 * Later layers win. Server-only (reads the filesystem and the DB). The
 * operator overlay is cached per process — a restart is needed to pick up
 * edits to that file — while the user's overrides are read fresh on every
 * call so UI edits apply to the next generation immediately. An unreadable
 * or invalid overlay file logs a warning and falls back to the defaults
 * instead of breaking generation.
 */
export async function loadPronunciationDictionary(userId?: string): Promise<PronunciationDictionary> {
  const base = getBasePronunciationDictionary();
  if (!userId) return base;
  const rows = await prisma.pronunciationOverride.findMany({
    where: { userId },
    select: { word: true, replacement: true },
    orderBy: { createdAt: 'asc' },
  });
  if (rows.length === 0) return base;
  return { ...base, ...Object.fromEntries(rows.map((r) => [r.word, r.replacement])) };
}
