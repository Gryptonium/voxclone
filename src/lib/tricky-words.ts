/**
 * Client-safe detection of words an English TTS model will likely
 * mispronounce, used by the studio's text field to suggest phonetic
 * spellings:
 *
 *   acronym     — ALL-CAPS abbreviations ("NASA", "HTTP", "TTS", "G7-VPN")
 *   mixed-case  — camelCase/PascalCase brand-style words ("iPhone", "VoxClone")
 *   non-english — words with diacritics or non-Latin scripts ("crème", "你好")
 *
 * Advisory by design: these are *likely* trouble, not definite errors, and
 * the suggestion is always the same — if the audio sounds wrong, spell the
 * word out phonetically in the text.
 */

export type TrickyWordKind = 'acronym' | 'mixed-case' | 'non-english';

export interface TrickyWord {
  word: string;
  kind: TrickyWordKind;
}

// Non-Latin scripts that an English model cannot pronounce at all.
const NON_LATIN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Greek}\p{Script=Hebrew}\p{Script=Devanagari}]/u;
// Any non-ASCII letter (é, ñ, ü, …) — likely a foreign word.
const HAS_DIACRITIC = /[^\x00-\x7F]/;
// camelCase ("iPhone", "eBay").
const CAMEL = /^[a-z]+[A-Z]/;
// PascalCase with an internal cap ("VoxClone", "WiFi", "McDonald").
const PASCAL = /^[A-Z][a-z]+[A-Z]/;
// All caps, optionally with digits ("NASA", "HTTP", "TTS", "G7VPN").
const ALL_CAPS = /^[A-Z0-9]+$/;
const HAS_TWO_CAPS = /[A-Z]{2}/;

const TOKEN = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

/** Words likely to be mispronounced, deduplicated, in order of appearance. */
export function findTrickyWords(text: string): TrickyWord[] {
  const out: TrickyWord[] = [];
  const seen = new Set<string>();
  for (const token of text.match(TOKEN) ?? []) {
    // Ignore apostrophes/hyphens for classification ("McDonald's", "G7-VPN").
    const core = token.replace(/['’-]+/g, '');
    if (core.length === 0) continue;

    let kind: TrickyWordKind | null = null;
    if (NON_LATIN.test(core) || HAS_DIACRITIC.test(core)) kind = 'non-english';
    else if (CAMEL.test(core) || PASCAL.test(core)) kind = 'mixed-case';
    else if (core.length >= 3 && ALL_CAPS.test(core) && HAS_TWO_CAPS.test(core)) kind = 'acronym';

    if (kind) {
      const key = `${token}:${kind}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ word: token, kind });
      }
    }
  }
  return out;
}
