/**
 * Text preprocessing layer for TTS synthesis (client-safe, no server-only
 * imports — used by the generation job before synthesis and unit-tested
 * directly).
 *
 * Diffusion-based TTS models synthesize from raw text tokens, so
 * what you send is what it reads. This layer makes the *synthesis copy* of
 * the text friendlier to the model without ever changing what the user typed:
 * the DB row, history, and the editor keep the original text; only the copy
 * handed to the provider is preprocessed.
 *
 * What it does:
 *   - Collapses stray whitespace and cleans repeated punctuation
 *     ("Wait!!!" → "Wait!", "?!", "..." → "…").
 *   - Expands numbers, years, dates, currency, percentages, decimals,
 *     ordinals, and clock times into spoken words ("$42.50" → "forty-two
 *     dollars and fifty cents", "March 5, 2024" → "March fifth twenty
 *     twenty-four"). Digit strings are the single biggest source of garbled
 *     TTS output, and comma-grouped numbers also confuse the server's
 *     chunker (it splits on commas), so expansion fixes both.
 *   - Guards sentence boundaries (space after "Hello.World"), which the
 *     server's chunker relies on to split text at natural breaks.
 *
 * Everything is intentionally conservative: tokens it can't confidently read
 * (version-like "1.2.3" is handled; phone numbers, fractions, units are not)
 * are left untouched rather than guessed at.
 */

export interface PreprocessOptions {
  /** Expand numbers/dates/currency/ordinals/times to words (default true). */
  expandNumbers?: boolean;
  /** Normalize whitespace and repeated punctuation (default true). */
  normalizePunctuation?: boolean;
}

// ------------------------------------------------------------ number to words
const ONES = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** 0–99 → words: 42 → "forty-two". */
export function twoDigitWords(n: number): string {
  if (n < 20) return ONES[n] ?? '';
  const ten = TENS[Math.floor(n / 10)] ?? '';
  const one = n % 10 === 0 ? '' : `-${ONES[n % 10]}`;
  return ten + one;
}

/** 0–999 → words: 123 → "one hundred twenty-three". */
export function threeDigitWords(n: number): string {
  if (n < 100) return twoDigitWords(n);
  const hundred = `${ONES[Math.floor(n / 100)]} hundred`;
  const rest = n % 100;
  return rest === 0 ? hundred : `${hundred} ${twoDigitWords(rest)}`;
}

/** 0–999,999,999 → words: 1,234 → "one thousand two hundred thirty-four". */
export function numberToWords(n: number): string {
  if (n < 0 || !Number.isFinite(n) || !Number.isInteger(n)) return '';
  if (n < 1000) return threeDigitWords(n);
  const parts: string[] = [];
  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1000);
  const rest = n % 1000;
  if (millions) parts.push(`${threeDigitWords(millions)} million`);
  if (thousands) parts.push(`${threeDigitWords(thousands)} thousand`);
  if (rest) parts.push(threeDigitWords(rest));
  return parts.join(' ');
}

const ORDINAL_SPECIAL: Record<number, string> = {
  1: 'first',
  2: 'second',
  3: 'third',
  4: 'fourth',
  5: 'fifth',
  6: 'sixth',
  7: 'seventh',
  8: 'eighth',
  9: 'ninth',
  10: 'tenth',
  11: 'eleventh',
  12: 'twelfth',
  13: 'thirteenth',
  14: 'fourteenth',
  15: 'fifteenth',
  16: 'sixteenth',
  17: 'seventeenth',
  18: 'eighteenth',
  19: 'nineteenth',
  20: 'twentieth',
  30: 'thirtieth',
  40: 'fortieth',
  50: 'fiftieth',
  60: 'sixtieth',
  70: 'seventieth',
  80: 'eightieth',
  90: 'ninetieth',
};

/** 1–999 → ordinal words: 21 → "twenty-first", 100 → "one hundredth". */
export function ordinalWords(n: number): string {
  if (n < 1 || n > 999 || !Number.isInteger(n)) return '';
  if (ORDINAL_SPECIAL[n]) return ORDINAL_SPECIAL[n];
  if (n < 100) {
    const ten = Math.floor(n / 10) * 10;
    const one = n % 10;
    // Only the final word is ordinalized: 21 → "twenty-first" (not
    // "twentieth-first"), 42 → "forty-second".
    return one === 0 ? (ORDINAL_SPECIAL[ten] ?? '') : `${TENS[ten / 10]}-${ORDINAL_SPECIAL[one]}`;
  }
  const hundred = Math.floor(n / 100);
  const rest = n % 100;
  if (rest === 0) return `${ONES[hundred]} hundredth`;
  return `${ONES[hundred]} hundred ${ordinalWords(rest)}`;
}

/**
 * Year-style reading for 4-digit years: 1984 → "nineteen eighty-four",
 * 2024 → "twenty twenty-four", 2000 → "two thousand", 1905 → "nineteen oh five".
 * Only meaningful for 1000–2099; anything else returns '' so callers fall
 * back to the cardinal reading.
 */
export function yearWords(n: number): string {
  if (!Number.isInteger(n) || n < 1000 || n > 2099) return '';
  if (n === 1000) return 'one thousand';
  if (n >= 2000) {
    const rest = n % 100;
    if (n === 2000) return 'two thousand';
    if (rest < 10) return `two thousand ${ONES[rest]}`;
    return `twenty ${twoDigitWords(rest)}`;
  }
  const century = Math.floor(n / 100); // 10–19
  const rest = n % 100;
  if (rest === 0) return `${ONES[century]} hundred`;
  if (rest < 10) return `${ONES[century]} oh ${ONES[rest]}`;
  return `${ONES[century]} ${twoDigitWords(rest)}`;
}

const spellDigits = (digits: string) => digits.split('').map((d) => ONES[Number(d)]).join(' ');

/** "3.14" → "three point one four" (digits after the point spelled out). */
const decimalToWords = (whole: string, frac: string) => {
  const wholeWords = yearOrCardinal(Number(whole));
  return `${wholeWords} point ${spellDigits(frac)}`;
};

/** 4-digit 1900–2099 reads as a year; anything else as a cardinal. */
function yearOrCardinal(n: number): string {
  const y = yearWords(n);
  return y || numberToWords(n);
}

// ----------------------------------------------------------- main preprocess

const SENTENCE_END = '[.!?…]';
const PUNCT_REPEAT = /([.!?…])\1+/g;
const INTERROBANG = /[!?][?!]+/g;
const ELLIPSIS_DOTS = /\.{3,}/g;
const COMMA_REPEAT = /,{2,}/g;

/** Split "1,234,567" → "1234567" so cardinal expansion can read it. */
const COMMA_GROUPED = /\b\d{1,3}(?:,\d{3})+\b/g;

/** 1–999,999,999 plain integers (also matches year-shaped numbers). */
const PLAIN_INT = /\b\d{1,9}\b/g;

/** "1.2.3" version strings → digits spelled out after "point". */
const VERSION_LIKE = /\b\d+\.\d+\.\d+(?:\.\d+)*\b/g;

/** "3.14" — decimals. Version strings are consumed earlier, so the trailing
 *  lookahead only needs to avoid word chars ("3.5mm", "v3.14") — a final
 *  sentence period after the decimal ("Pi is 3.14.") is allowed. */
const DECIMAL = /(?<!\w)\d+\.\d+(?!\w)/g;

/** "March 5" → the day reads as an ordinal ("March fifth"). Runs before the
 *  generic number rules so a date is never read as "March five". */
const DATE_DAY = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})\b/gi;

/** "3rd", "21st", "42nd", "100th" (1–999). */
const ORDINAL = /\b(\d{1,3})(st|nd|rd|th)\b/gi;

/** "$42", "$42.50", "€10", "£2.99". */
const CURRENCY = /([$€£¥])\s*(\d{1,9})(?:\.(\d{1,2}))?/g;

/** "42%", "12.5%". */
const PERCENT = /\b(\d{1,9}(?:\.\d+)?)\s*%/g;

/** "3:30 PM", "14:05" — the colon is dropped so the time reads as words. */
const CLOCK_TIME = /\b(\d{1,2}):(\d{2})(?:\s*(a\.?m\.?|p\.?m\.?|am|pm))?\b/gi;

/** Insert a space after sentence punctuation when glued to a word (digits
 *  excluded — decimals/versions are expanded before this runs, and a bare
 *  "1.5" must never become "1. 5"). */
const GLUED_SENTENCE = /([.!?…])(?=[A-Za-z'"“”])/g;

/** Insert a space after a comma when glued to a word (not a digit — numbers
 *  are expanded before this runs, so any remaining digit adjacency is
 *  deliberate, e.g. "3,000" would already be words). */
const GLUED_COMMA = /,([A-Za-z"“”])/g;

const collapseWhitespace = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Preprocess a user-supplied text for synthesis. Returns a normalized copy;
 * the caller decides what to store/display (the original should be kept
 * untouched). Falls back to the input unchanged when nothing matches.
 */
export function preprocessForSynthesis(raw: string, opts?: PreprocessOptions): string {
  const expandNumbers = opts?.expandNumbers ?? true;
  const normalizePunctuation = opts?.normalizePunctuation ?? true;
  if (!raw.trim()) return raw;

  let text = collapseWhitespace(raw);

  if (expandNumbers) {
    // Order matters — each step consumes patterns the next step would
    // misread (currency before decimal, percent before plain int, …).
    text = text.replace(CURRENCY, (_m, symbol: string, dollars: string, cents: string) => {
      const d = Number(dollars);
      const c = cents ? Number(cents) : 0;
      const dollarWord = symbol === '$' ? 'dollars' : symbol === '€' ? 'euros' : symbol === '£' ? 'pounds' : 'yen';
      const dollarSingular = symbol === '$' ? 'dollar' : symbol === '€' ? 'euro' : symbol === '£' ? 'pound' : 'yen';
      const whole = d === 1 ? `one ${dollarSingular}` : `${numberToWords(d)} ${dollarWord}`;
      if (c === 0) return whole;
      const centsPart = c === 1 ? 'one cent' : `${numberToWords(c)} cents`;
      if (d === 0) return centsPart;
      return `${whole} and ${centsPart}`;
    });
    text = text.replace(PERCENT, (_m, n: string) => {
      const value = n.includes('.') ? decimalToWords(n.split('.')[0], n.split('.')[1]) : numberToWords(Number(n));
      return `${value} percent`;
    });
    text = text.replace(DATE_DAY, (_m, month: string, day: string) => `${month} ${ordinalWords(Number(day))}`);
    text = text.replace(VERSION_LIKE, (m) => {
      const parts = m.split('.');
      return `${yearOrCardinal(Number(parts[0]))} point ${parts.slice(1).map(spellDigits).join(' point ')}`;
    });
    text = text.replace(DECIMAL, (m) => {
      const [whole, frac] = m.split('.');
      return decimalToWords(whole, frac);
    });
    text = text.replace(ORDINAL, (_m, digits: string, _suffix: string) => ordinalWords(Number(digits)));
    text = text.replace(COMMA_GROUPED, (m) => numberToWords(Number(m.replace(/,/g, ''))));
    text = text.replace(CLOCK_TIME, (_m, h: string, min: string, meridiem?: string) => {
      const hour = Number(h);
      const minute = Number(min);
      const timeWords = `${numberToWords(hour)} ${minute === 0 ? '' : twoDigitWords(minute)}`.trim();
      return meridiem ? `${timeWords} ${meridiem.replace(/\./g, '')}` : timeWords;
    });
    text = text.replace(PLAIN_INT, (m) => yearOrCardinal(Number(m)));
  }

  if (normalizePunctuation) {
    // Ellipsis must collapse before the repeat rule, else "..." becomes ".".
    text = text
      .replace(INTERROBANG, (m) => (m.includes('?') ? '?' : '!'))
      .replace(ELLIPSIS_DOTS, '…')
      .replace(PUNCT_REPEAT, (m) => m[0])
      .replace(COMMA_REPEAT, ',')
      .replace(GLUED_SENTENCE, '$1 ')
      .replace(GLUED_COMMA, ', $1');
  }

  return collapseWhitespace(text);
}
