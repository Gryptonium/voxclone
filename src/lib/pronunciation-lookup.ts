import 'server-only';
import { env } from './env';
import { log } from './errors';
import { prisma } from './db';
import { DEFAULT_PRONUNCIATION_OVERRIDES } from './pronunciation';
import { loadPronunciationDictionary } from './pronunciation-loader';
import { resolveHeteronymsInText } from './heteronyms';
import { getPronunciationCapabilities, toTtsPronunciation } from './pronunciation-capabilities';
import { findTrickyWords } from './tricky-words';
import { lookupFromDictionary } from './dictionary-lookup';
import type { PronunciationDictionary } from './pronunciation';

// Network lookups are capped and run with limited concurrency so a long text
// with many unknown words can never stall the start of a generation. Successful
// hits are cached, so this cost is paid once per word per language.
const MAX_EXTERNAL_LOOKUPS_PER_GENERATION = 10;
const EXTERNAL_LOOKUP_CONCURRENCY = 5;

/**
 * Automatic pronunciation lookup for the synthesis pipeline.
 *
 * Before synthesis, candidate words (acronyms, mixed-case brands, long
 * unknown words) are resolved through a priority chain:
 *
 *   1. User-defined pronunciation override      (PronunciationOverride table)
 *   2. Local cached pronunciation                (PronunciationCache table)
 *   3. Context-aware heteronym resolution        (read/live/lead/… by grammar)
 *   4. Trusted local dictionary                  (built-in overrides)
 *   5. External dictionary                        (Free Dictionary API by
 *                                                  default; override with
 *                                                  VOCLONE_PRONUNCIATION_LOOKUP_URL)
 *   6. Original word as fallback
 *
 * Successful lookups are stored in the cache so repeated generations don't
 * hit the network again. The external service is strictly optional: any
 * failure is logged and skipped, and generation proceeds with the original
 * text. The user's visible text is never modified — substitutions happen only
 * on the synthesis copy.
 */

export interface LookupHit {
  word: string;
  language: string;
  ipa?: string | null;
  /** The pronunciation in the TTS engine's supported format. */
  ttsText: string;
  source: 'heteronym' | 'local' | 'cache' | 'external';
}

const isEnglish = (language: string) => language.toLowerCase().startsWith('en');

/** Tier 4: the built-in dictionary (pronunciation-friendly spellings). */
function localDictionaryLookup(word: string): { ttsText: string; ipa?: string } | null {
  const hit = DEFAULT_PRONUNCIATION_OVERRIDES[word];
  return hit ? { ttsText: hit } : null;
}

/**
 * Tier 5 lookup against an explicit URL (testable without env coupling).
 * Contract: GET {url}?word=…&language=… → JSON { "ipa": "…", "text": "…" }.
 * Any failure (network, timeout, non-2xx, malformed) returns null — the
 * external service must never break generation.
 */
export async function externalLookupWithUrl(
  url: string,
  word: string,
  language: string,
  timeoutMs: number
): Promise<{ ipa?: string | null; text: string } | null> {
  try {
    const res = await fetch(`${url}?word=${encodeURIComponent(word)}&language=${encodeURIComponent(language)}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { ipa?: string; text?: string };
    const text = json.text?.trim();
    if (!text) return null;
    return { ipa: json.ipa?.trim() || null, text };
  } catch (err) {
    log('warn', 'pronunciation lookup skipped (external service unavailable)', {
      word,
      message: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
    });
    return null;
  }
}

/**
 * Tier 5: external pronunciation, strictly best-effort. Uses the operator's
 * custom endpoint when configured (VOCLONE_PRONUNCIATION_LOOKUP_URL), else the
 * built-in Free Dictionary API adapter. Both are disabled entirely by
 * VOCLONE_PRONUNCIATION_LOOKUP_ENABLED=false and never fail generation.
 */
async function externalLookup(word: string, language: string): Promise<{ ipa?: string | null; text: string } | null> {
  if (!env.VOCLONE_PRONUNCIATION_LOOKUP_ENABLED) return null;
  const url = env.VOCLONE_PRONUNCIATION_LOOKUP_URL.trim();
  const timeoutMs = env.VOCLONE_PRONUNCIATION_LOOKUP_TIMEOUT_MS;
  if (url) return externalLookupWithUrl(url, word, language, timeoutMs);
  return lookupFromDictionary(word, language, timeoutMs);
}

/** Run external lookups with a small worker pool (never all at once). */
async function runExternalLookups(
  words: string[],
  language: string
): Promise<Map<string, { ipa?: string | null; text: string }>> {
  const results = new Map<string, { ipa?: string | null; text: string }>();
  if (words.length === 0) return results;
  let next = 0;
  const worker = async () => {
    while (next < words.length) {
      const word = words[next++];
      const hit = await externalLookup(word, language);
      if (hit) results.set(word, hit);
    }
  };
  await Promise.all(Array.from({ length: Math.min(EXTERNAL_LOOKUP_CONCURRENCY, words.length) }, worker));
  return results;
}

/** Persist a successful lookup so it never needs the network again. */
export async function cachePronunciation(
  word: string,
  language: string,
  hit: { ipa?: string | null; ttsText: string; source: string }
): Promise<void> {
  await prisma.pronunciationCache.upsert({
    where: { word_language: { word, language } },
    update: { ipa: hit.ipa ?? null, ttsText: hit.ttsText, source: hit.source, isUserOverride: false },
    create: { word, language, ipa: hit.ipa ?? null, ttsText: hit.ttsText, source: hit.source },
  });
}

/**
 * Words worth looking up: flagged tricky words (acronyms, mixed-case, foreign
 * script) plus unknown words long enough to plausibly be names or technical
 * terms. Common short words are left to the model's own reading.
 */
export function collectLookupCandidates(text: string, alreadyKnown: Set<string>): string[] {
  const candidates = new Set<string>();
  for (const { word, kind } of findTrickyWords(text)) {
    candidates.add(word.toLowerCase());
  }
  for (const token of text.toLowerCase().match(/[a-z]{6,}/g) ?? []) {
    if (!alreadyKnown.has(token)) candidates.add(token);
  }
  return [...candidates];
}

/**
 * Build the effective pronunciation dictionary for a generation: user
 * overrides + built-ins (via loadPronunciationDictionary), overlaid with
 * context-aware heteronym resolutions, cached lookups, and — for still-unknown
 * candidates — best-effort local/external lookups persisted to the cache.
 *
 * The result is only ever applied to the synthesis copy of the text.
 */
export async function buildSynthesisDictionary(opts: {
  userId?: string;
  text: string;
  language: string;
  providerId: string;
}): Promise<PronunciationDictionary> {
  // Copy the base before mutating: the loader returns the shared cached base
  // dictionary, and heteronym/cache/external resolutions must never leak into
  // other requests or subsequent generations.
  const dict: PronunciationDictionary = { ...(await loadPronunciationDictionary(opts.userId)) };
  const capabilities = getPronunciationCapabilities(opts.providerId);
  const english = isEnglish(opts.language);

  // Tier 3 — context-aware heteronyms (English only). Added before cache rows
  // so a context-free cached entry can't override a context-correct reading.
  if (english) {
    for (const [word, entry] of resolveHeteronymsInText(opts.text)) {
      if (!(word in dict)) {
        const tts = toTtsPronunciation(entry, capabilities);
        if (tts) dict[word] = tts;
      }
    }
  }

  // Candidates for cache + external lookup.
  const known = new Set([...Object.keys(dict), ...Object.keys(DEFAULT_PRONUNCIATION_OVERRIDES)]);
  const candidates = collectLookupCandidates(opts.text, known);
  if (candidates.length === 0) return dict;

  // Tier 2 — local cache.
  const cached = await prisma.pronunciationCache.findMany({
    where: { word: { in: candidates }, language: opts.language },
  });
  for (const row of cached) {
    if (!(row.word in dict)) dict[row.word] = row.ttsText;
  }

  // Tier 4 — local dictionary (cheap, no network).
  const unresolved: string[] = [];
  for (const word of candidates) {
    if (word in dict) continue;
    const local = localDictionaryLookup(word);
    if (local) {
      dict[word] = toTtsPronunciation(local, capabilities) ?? local.ttsText;
      continue;
    }
    unresolved.push(word);
  }

  // Tier 5 — external dictionary (capped + concurrent so a long text can't
  // stall the job; successful hits are persisted to the cache).
  const hits = await runExternalLookups(unresolved.slice(0, MAX_EXTERNAL_LOOKUPS_PER_GENERATION), opts.language);
  for (const [word, hit] of hits) {
    const tts = toTtsPronunciation({ ipa: hit.ipa, ttsText: hit.text }, capabilities);
    if (!tts) continue;
    await cachePronunciation(word, opts.language, {
      ipa: hit.ipa,
      ttsText: hit.text,
      source: 'external',
    });
    dict[word] = tts;
  }

  return dict;
}
