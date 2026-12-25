/**
 * Reusable pronunciation dictionary — maps problematic words to
 * pronunciation-friendly spellings used internally during synthesis, while
 * the UI and history keep the original text the user typed.
 *
 * Two layers:
 *   1. Built-in defaults (below) covering the common cases TTS engines garble.
 *   2. A custom JSON overlay (`pronunciation-overrides.json` by default,
 *      override the path with VOCLONE_PRONUNCIATION_FILE) merged on top at
 *      runtime — see src/lib/pronunciation-loader.ts (server-only).
 *
 * All replacements are whole-word, so "NVIDIA" never becomes
 * "en-vee-dee-uhNVIDIA". Dotted abbreviations ("e.g.", "etc.") may sit
 * directly against punctuation ("e.g.,") and are matched accordingly.
 */

export interface PronunciationDictionary {
  [word: string]: string;
}

export const DEFAULT_PRONUNCIATION_OVERRIDES: PronunciationDictionary = {
  // --- Abbreviations TTS reads as single words or stumbles on ---
  'e.g.': 'for example',
  'i.e.': 'that is',
  'etc.': 'et cetera',
  'vs.': 'versus',
  'cf.': 'see',
  'a.k.a.': 'also known as',
  aka: 'also known as',
  'n/a': 'not available',
  // NOTE: deliberately NOT here — 'no.' (negation vs. number) and 'est.'
  // (established vs. Eastern Time) are too ambiguous to rewrite safely.
  'dept.': 'department',
  'st.': 'Saint',
  'ph.d.': 'pee aitch dee',
  'a.m.': 'A M',
  'p.m.': 'P M',
  'b.c.': 'before Christ',
  'a.d.': 'A D',
  // --- Titles (also protect the chunker from splitting at their dots) ---
  'dr.': 'Doctor',
  'mr.': 'Mister',
  'mrs.': 'Missus',
  'ms.': 'Miss',
  'prof.': 'Professor',
  'rev.': 'Reverend',
  'u.s.': 'United States',
  'u.k.': 'United Kingdom',
  'u.s.a.': 'United States of America',
  // --- Month / weekday abbreviations → full names (also fixes date chunking) ---
  'jan.': 'January',
  'feb.': 'February',
  'mar.': 'March',
  'apr.': 'April',
  'jun.': 'June',
  'jul.': 'July',
  'aug.': 'August',
  'sep.': 'September',
  'sept.': 'September',
  'oct.': 'October',
  'nov.': 'November',
  'dec.': 'December',
  'mon.': 'Monday',
  'tue.': 'Tuesday',
  'tues.': 'Tuesday',
  'wed.': 'Wednesday',
  'thu.': 'Thursday',
  'thur.': 'Thursday',
  'thurs.': 'Thursday',
  'fri.': 'Friday',
  'sat.': 'Saturday',
  'sun.': 'Sunday',
  // --- Technical terms commonly mispronounced by English TTS models ---
  nvidia: 'en-vee-dee-uh',
  asap: 'ay ess ay pee',
  'wi-fi': 'wye fye',
  ethernet: 'ee-ther-net',
  ubuntu: 'oo-boon-too',
  'sql server': 'see kwell server',
};

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Apply pronunciation overrides to text (word-boundary replacement,
 * case-insensitive). Dotted keys may be followed directly by punctuation
 * ("e.g.," → "for example,"). Returns the same string when nothing matches.
 */
export function applyPronunciationOverrides(text: string, dictionary: PronunciationDictionary): string {
  let out = text;
  for (const [key, value] of Object.entries(dictionary)) {
    if (!key.trim() || !value.trim()) continue;
    if (key.includes('.')) {
      // "e.g." inside "e.g.," — boundary after the key may be punctuation.
      out = out.replace(new RegExp(`\\b${escapeRegExp(key)}(?=[\\s,;:.!?…"'()\\[\\]]|$)`, 'gi'), value.trim());
    } else {
      out = out.replace(new RegExp(`\\b${escapeRegExp(key)}\\b`, 'gi'), value.trim());
    }
  }
  return out;
}
