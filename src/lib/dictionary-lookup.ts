import 'server-only';
import { log } from './errors';
import { ipaToRespelling, isEnglishLanguage, wiktionaryLanguageCode } from './ipa-respell';

/**
 * Multi-language pronunciation adapter.
 *
 * - English: Free Dictionary API (dictionaryapi.dev — Wiktionary-derived, no key).
 * - French / German / Spanish: Wiktionary REST API
 *   (https://{lang}.wiktionary.org/api/rest_v1/page/definition/{word}).
 *
 * This is the default tier-5 lookup. An operator can override it entirely by
 * setting VOCLONE_PRONUNCIATION_LOOKUP_URL (custom `{ipa, text}` contract) or
 * disable outbound lookups with VOCLONE_PRONUNCIATION_LOOKUP_ENABLED=false.
 *
 * Any failure — network, timeout, non-2xx, malformed body, missing IPA,
 * unrecognized phonemes — returns null so the caller falls back to the
 * original word. Generation never depends on this service.
 */

const FREE_DICTIONARY_URL = 'https://api.dictionaryapi.dev/api/v2/entries/en';

/**
 * Look up `word` and return its IPA plus a pronunciation-friendly respelling
 * derived from it, or null when no usable pronunciation exists.
 *
 * English requests use the Free Dictionary API. French, German, and Spanish
 * requests use the Wiktionary REST API. Any other language returns null.
 */
export async function lookupFromDictionary(
  word: string,
  language: string,
  timeoutMs: number
): Promise<{ ipa?: string | null; text: string } | null> {
  const lang = wiktionaryLanguageCode(language);
  if (!lang) return null;

  // English → Free Dictionary API; others → Wiktionary REST API.
  if (isEnglishLanguage(language)) {
    return lookupEnglishFreeDictionary(word, timeoutMs);
  }
  return lookupWiktionary(word, lang, timeoutMs);
}

// ---------------------------------------------------------------------------
// English — Free Dictionary API (dictionaryapi.dev)
// ---------------------------------------------------------------------------

async function lookupEnglishFreeDictionary(
  word: string,
  timeoutMs: number
): Promise<{ ipa?: string | null; text: string } | null> {
  try {
    const res = await fetch(`${FREE_DICTIONARY_URL}/${encodeURIComponent(word.toLowerCase())}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const entries = (await res.json()) as unknown;
    if (!Array.isArray(entries) || entries.length === 0) return null;
    const ipa = extractEnglishIpa(entries[0]);
    if (!ipa) return null;
    const text = ipaToRespelling(ipa);
    if (!text) return null;
    return { ipa, text } as { ipa?: string | null; text: string };
  } catch (err) {
    log('warn', 'dictionary pronunciation lookup skipped (service unavailable)', {
      word,
      message: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
    });
    return null;
  }
}

interface EnglishDictionaryEntry {
  phonetic?: string;
  phonetics?: Array<{ text?: string }>;
}

/** Prefer the top-level `phonetic` field, then the first phonetics entry with text. */
function extractEnglishIpa(entry: EnglishDictionaryEntry): string | null {
  const phonetic = entry.phonetic?.trim();
  if (phonetic) return phonetic;
  for (const p of entry.phonetics ?? []) {
    const text = p.text?.trim();
    if (text) return text;
  }
  return null;
}

// ---------------------------------------------------------------------------
// French / German / Spanish — Wiktionary REST API
// ---------------------------------------------------------------------------

interface WiktionaryPronunciation {
  ipa?: string;
  ipas?: string[];
}

interface WiktionaryDefinition {
  pronunciations?: WiktionaryPronunciation[];
}

interface WiktionaryLanguagePage {
  definitions?: WiktionaryDefinition[];
  pronunciations?: WiktionaryPronunciation[];
}

/**
 * Fetch IPA from the Wiktionary REST API for a non-English language.
 *
 * Response shape (per-language page):
 * ```json
 * { "fr": { "definitions": [...], "pronunciations": [{ "ipa": "/bɔ̃.ʒuʁ/" }] } }
 * ```
 *
 * We extract the first IPA from `pronunciations.ipa`, then from
 * `pronunciations.ipas[0]`, then from `definitions[0].pronunciations`, falling
 * back to null if none of those carry IPA.
 */
async function lookupWiktionary(
  word: string,
  lang: string,
  timeoutMs: number
): Promise<{ ipa?: string | null; text: string } | null> {
  const url = `https://${lang}.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word.toLowerCase())}`;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as Record<string, WiktionaryLanguagePage> | null;
    if (!body || typeof body !== 'object') return null;

    const langPage = body[lang];
    if (!langPage) return null;

    const ipa = extractWiktionaryIpa(langPage);
    if (!ipa) return null;

    const text = ipaToRespelling(ipa);
    if (!text) return null;
    return { ipa, text };
  } catch (err) {
    log('warn', 'dictionary pronunciation lookup skipped (service unavailable)', {
      word,
      message: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
    });
    return null;
  }
}

/** Extract the first IPA string from a Wiktionary per-language page. */
function extractWiktionaryIpa(langPage: WiktionaryLanguagePage): string | null {
  // 1. Top-level pronunciations array (most common for fr/de/es).
  const topIpa = ipaFromPronunciations(langPage.pronunciations);
  if (topIpa) return topIpa;

  // 2. First definition's pronunciations.
  for (const def of langPage.definitions ?? []) {
    const defIpa = ipaFromPronunciations(def.pronunciations);
    if (defIpa) return defIpa;
  }

  return null;
}

/** Return the first IPA from a Wiktionary pronunciations array. */
function ipaFromPronunciations(
  pronunciations?: WiktionaryPronunciation[]
): string | null {
  if (!Array.isArray(pronunciations)) return null;
  for (const p of pronunciations) {
    const ipa = p.ipa?.trim();
    if (ipa) return ipa;
    const first = p.ipas?.[0]?.trim();
    if (first) return first;
  }
  return null;
}
