/**
 * IPA → pronunciation-friendly English respelling (client-safe, no imports).
 *
 * Every provider in this app has no IPA/phoneme input channel, so
 * phonetic data from a dictionary API must be turned into letters the model can
 * actually say. This converter maps English IPA phonemes to a conservative
 * letter approximation ("machine" /məˈʃiːn/ → "muhsheen") using longest-first
 * matching. When the IPA contains a symbol outside the table (foreign sounds,
 * garbage), it returns null so the caller falls back to the original word
 * rather than emitting a mangled respelling.
 */

/** English-language check shared by the lookup chain ("en", "en-US", "en-GB"). */
export function isEnglishLanguage(language: string): boolean {
  return language.toLowerCase().startsWith('en');
}

/** Languages supported by the Wiktionary REST API adapter. */
const WIKTIONARY_LANGUAGES = ['en', 'fr', 'de', 'es'] as const;

/**
 * Detect whether `language` is one of the languages supported by the
 * Wiktionary adapter (en, fr, de, es) and return its two-letter code,
 * or null when unsupported.
 */
export function wiktionaryLanguageCode(language: string): string | null {
  const prefix = language.toLowerCase().split(/[-_]/)[0];
  if (WIKTIONARY_LANGUAGES.includes(prefix as (typeof WIKTIONARY_LANGUAGES)[number])) {
    return prefix;
  }
  return null;
}

// Vowels and r-colored sequences first so multi-character phonemes win over
// their single-character parts ("eɪ" → "ay", never "e"+"ɪ").
const TABLE: Array<[string, string]> = [
  // r-colored / diphthong sequences (longest first)
  ['eɪər', 'air'],
  ['aʊər', 'ower'],
  ['aɪər', 'ire'],
  ['ɔɪər', 'oyer'],
  ['eɪ', 'ay'],
  ['aɪ', 'eye'],
  ['aʊ', 'ow'],
  ['ɔɪ', 'oy'],
  ['oʊ', 'oh'],
  ['ɪər', 'eer'],
  ['eər', 'air'],
  ['ʊər', 'oor'],
  ['juː', 'yoo'],
  ['ju', 'yoo'],
  ['ɜːr', 'ur'],
  ['ɜr', 'ur'],
  ['ɑːr', 'ar'],
  ['ɑr', 'ar'],
  ['ɔːr', 'or'],
  ['ɔr', 'or'],
  ['ɪr', 'ir'],
  ['ɛr', 'er'],
  ['ʊr', 'ur'],
  ['iː', 'ee'],
  ['uː', 'oo'],
  ['ɑː', 'ah'],
  ['ɔː', 'aw'],
  ['ɜː', 'ur'],
  // single vowels
  ['i', 'ee'],
  ['ɪ', 'ih'],
  ['ɛ', 'eh'],
  ['æ', 'a'],
  ['ɑ', 'ah'],
  ['ɒ', 'o'],
  ['ɔ', 'aw'],
  ['ʊ', 'uh'],
  ['u', 'oo'],
  ['ʌ', 'uh'],
  ['ɜ', 'ur'],
  ['ə', 'uh'],
  ['ɚ', 'er'],
  ['ɝ', 'ur'],
  // consonants (multi-char first)
  ['tʃ', 'ch'],
  ['dʒ', 'j'],
  ['ʃ', 'sh'],
  ['ʒ', 'zh'],
  ['θ', 'th'],
  ['ð', 'th'],
  ['ŋ', 'ng'],
  ['ɹ', 'r'],
  ['ɻ', 'r'],
  ['ɾ', 't'],
  ['ʔ', 't'],
  ['x', 'k'],
  ['j', 'y'],
  ['p', 'p'],
  ['b', 'b'],
  ['t', 't'],
  ['d', 'd'],
  ['k', 'k'],
  ['g', 'g'],
  ['f', 'f'],
  ['v', 'v'],
  ['s', 's'],
  ['z', 'z'],
  ['h', 'h'],
  ['m', 'm'],
  ['n', 'n'],
  ['l', 'l'],
  ['r', 'r'],
  ['w', 'w'],
];

/** IPA ornaments that carry no sound: stress marks, syllable dots, length
 *  marks, slashes, brackets, and whitespace. */
const NOISE = /[ˈˌ'.ː/\\[\]()\s-]/g;

/**
 * Convert an English IPA string into a pronounceable letter approximation, or
 * null when the input is empty or contains phonemes we can't map confidently.
 */
export function ipaToRespelling(ipa: string | null | undefined): string | null {
  if (!ipa) return null;
  const cleaned = ipa.replace(NOISE, '');
  if (!cleaned) return null;
  let out = '';
  let i = 0;
  while (i < cleaned.length) {
    let matched: string | null = null;
    for (const [symbol, respell] of TABLE) {
      if (cleaned.startsWith(symbol, i)) {
        matched = respell;
        i += symbol.length;
        break;
      }
    }
    if (matched === null) return null; // unrecognized phoneme — stay silent
    out += matched;
  }
  return out;
}
