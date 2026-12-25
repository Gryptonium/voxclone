/**
 * VoxClone Quality Lab — Text Comparison
 *
 * Normalizes expected vs transcribed text, computes word error rate,
 * detects truncation, repetition, and important term issues.
 */

// ---------------------------------------------------------------------------
// Text normalization
// ---------------------------------------------------------------------------

/** Normalize text for comparison: lowercase, strip punctuation, collapse whitespace. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/['']/g, "'")          // normalize smart quotes
    .replace(/[""]/g, '"')          // normalize smart double quotes
    .replace(/[""]/g, '"')
    .replace(/[^\w\s']/g, ' ')      // remove punctuation except apostrophes
    .replace(/\bcan't\b/g, 'cannot')
    .replace(/\bwon't\b/g, 'will not')
    .replace(/\bdon't\b/g, 'do not')
    .replace(/\bisn't\b/g, 'is not')
    .replace(/\baren't\b/g, 'are not')
    .replace(/\bweren't\b/g, 'were not')
    .replace(/\bwasn't\b/g, 'was not')
    .replace(/\bhasn't\b/g, 'has not')
    .replace(/\bhaven't\b/g, 'have not')
    .replace(/\bdoesn't\b/g, 'does not')
    .replace(/\bdidn't\b/g, 'did not')
    .replace(/\bcouldn't\b/g, 'could not')
    .replace(/\bwouldn't\b/g, 'would not')
    .replace(/\bshouldn't\b/g, 'should not')
    .replace(/\blet's\b/g, 'let us')
    .replace(/\bthat's\b/g, 'that is')
    .replace(/\bthere's\b/g, 'there is')
    .replace(/\bhere's\b/g, 'here is')
    .replace(/\bwhat's\b/g, 'what is')
    .replace(/\bwho's\b/g, 'who is')
    .replace(/\bit's\b/g, 'it is')
    .replace(/\bhe's\b/g, 'he is')
    .replace(/\bshe's\b/g, 'she is')
    .replace(/\s+/g, ' ')           // collapse whitespace
    .trim();
}

/** Tokenize normalized text into words. */
export function tokenize(text: string): string[] {
  return normalizeText(text).split(' ').filter(Boolean);
}

// ---------------------------------------------------------------------------
// Word Error Rate (Levenshtein-based)
// ---------------------------------------------------------------------------

/**
 * Compute word error rate between expected and transcribed text.
 * WER = (substitutions + insertions + deletions) / reference_length
 * Returns a value between 0 (perfect match) and 1+ (worse than all wrong).
 */
export function wordErrorRate(expected: string, transcribed: string): number {
  const ref = tokenize(expected);
  const hyp = tokenize(transcribed);

  if (ref.length === 0) return hyp.length === 0 ? 0 : 1;

  // Dynamic programming: edit distance at word level
  const n = ref.length;
  const m = hyp.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));

  for (let i = 0; i <= n; i++) dp[i]![0] = i;
  for (let j = 0; j <= m; j++) dp[0]![j] = j;

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (ref[i - 1] === hyp[j - 1]) {
        dp[i]![j] = dp[i - 1]![j - 1]!;
      } else {
        dp[i]![j] = 1 + Math.min(
          dp[i - 1]![j]!,      // deletion
          dp[i]![j - 1]!,      // insertion
          dp[i - 1]![j - 1]!,  // substitution
        );
      }
    }
  }

  return dp[n]![m]! / n;
}

// ---------------------------------------------------------------------------
// Truncation detection
// ---------------------------------------------------------------------------

export interface TruncationResult {
  detected: boolean;
  expectedEnding: string;
  actualEnding: string;
  /** How many trailing words are missing. */
  missingWords: number;
  confidence: number;
}

/**
 * Detect if the transcribed text is truncated compared to the expected text.
 */
export function detectTruncation(expected: string, transcribed: string): TruncationResult {
  const expectedTokens = tokenize(expected);
  const transcribedTokens = tokenize(transcribed);

  if (expectedTokens.length === 0 || transcribedTokens.length === 0) {
    return { detected: false, expectedEnding: '', actualEnding: '', missingWords: 0, confidence: 0 };
  }

  // Check if the last N words of transcribed match the last N words of expected
  // and the expected has more words after
  const transcribedLast3 = transcribedTokens.slice(-3).join(' ');
  const expectedLast5 = expectedTokens.slice(-5).join(' ');
  const expectedLast3 = expectedTokens.slice(-3).join(' ');

  // Simple heuristic: if expected has significantly more words
  if (expectedTokens.length > transcribedTokens.length + 3) {
    // Check if the transcription ends mid-sentence
    const lastTranscribedWord = transcribedTokens[transcribedTokens.length - 1]!;
    const matchingIdx = expectedTokens.lastIndexOf(lastTranscribedWord);

    if (matchingIdx >= 0 && matchingIdx < expectedTokens.length - 3) {
      const missingWords = expectedTokens.length - matchingIdx - 1;
      return {
        detected: true,
        expectedEnding: expectedTokens.slice(-5).join(' '),
        actualEnding: transcribedTokens.slice(-3).join(' '),
        missingWords,
        confidence: Math.min(0.95, 0.5 + missingWords * 0.1),
      };
    }

    // Even without finding a matching word, check the ratio
    const ratio = transcribedTokens.length / expectedTokens.length;
    if (ratio < 0.7) {
      return {
        detected: true,
        expectedEnding: expectedTokens.slice(-5).join(' '),
        actualEnding: transcribedTokens.slice(-3).join(' '),
        missingWords: expectedTokens.length - transcribedTokens.length,
        confidence: 0.7,
      };
    }
  }

  return { detected: false, expectedEnding: '', actualEnding: '', missingWords: 0, confidence: 0 };
}

// ---------------------------------------------------------------------------
// Repetition detection
// ---------------------------------------------------------------------------

export interface RepetitionResult {
  detected: boolean;
  repeatedPhrase: string;
  occurrences: number;
  confidence: number;
}

/**
 * Detect accidental repeated phrases in the transcribed text that
 * are NOT present in the expected text.
 */
export function detectRepetition(expected: string, transcribed: string): RepetitionResult {
  const expectedTokens = tokenize(expected);
  const transcribedTokens = tokenize(transcribed);

  if (transcribedTokens.length < 6) {
    return { detected: false, repeatedPhrase: '', occurrences: 0, confidence: 0 };
  }

  // Look for 2-5 word phrases that repeat in transcription but not in expected
  for (let phraseLen = 5; phraseLen >= 2; phraseLen--) {
    const expectedPhraseSet = new Set<string>();
    for (let i = 0; i <= expectedTokens.length - phraseLen; i++) {
      expectedPhraseSet.add(expectedTokens.slice(i, i + phraseLen).join(' '));
    }

    const phraseCount = new Map<string, number>();
    for (let i = 0; i <= transcribedTokens.length - phraseLen; i++) {
      const phrase = transcribedTokens.slice(i, i + phraseLen).join(' ');
      phraseCount.set(phrase, (phraseCount.get(phrase) ?? 0) + 1);
    }

    for (const [phrase, count] of phraseCount) {
      if (count >= 2 && !expectedPhraseSet.has(phrase)) {
        return {
          detected: true,
          repeatedPhrase: phrase,
          occurrences: count,
          confidence: Math.min(0.9, 0.4 + count * 0.15),
        };
      }
    }
  }

  return { detected: false, repeatedPhrase: '', occurrences: 0, confidence: 0 };
}

// ---------------------------------------------------------------------------
// Important term verification
// ---------------------------------------------------------------------------

export interface TermCheckResult {
  term: string;
  found: boolean;
  /** Whether the term appears in the expected text. */
  inExpected: boolean;
  /** Whether the term (or close variant) appears in the transcription. */
  inTranscription: boolean;
  /** Whether the transcription suggests mispronunciation. */
  possibleMispronunciation: boolean;
}

/**
 * Check if important terms from the glossary are properly represented.
 */
export function checkImportantTerms(
  expected: string,
  transcribed: string,
  glossaryTerms: Array<{ term: string; pronunciation: string }>,
): TermCheckResult[] {
  const expectedNorm = normalizeText(expected);
  const transcribedNorm = normalizeText(transcribed);

  return glossaryTerms.map(({ term }) => {
    const termNorm = normalizeText(term);
    const inExpected = expectedNorm.includes(termNorm);
    const inTranscription = transcribedNorm.includes(termNorm);

    // Simple heuristic: if the term is in expected but not in transcription,
    // check for phonetically similar fragments
    let possibleMispronunciation = false;
    if (inExpected && !inTranscription) {
      // Check if any sub-part of the term appears (suggesting partial pronunciation)
      const parts = termNorm.split(/[\s-]+/);
      const hasPartial = parts.some((p) => p.length > 2 && transcribedNorm.includes(p));
      possibleMispronunciation = !hasPartial; // If no part matches at all, likely mispronounced
    }

    return {
      term,
      found: inTranscription,
      inExpected,
      inTranscription,
      possibleMispronunciation,
    };
  });
}

// ---------------------------------------------------------------------------
// Wrong-asset detection (basic)
// ---------------------------------------------------------------------------

/**
 * Basic check: does the transcription look like it could be from a
 * completely different script? Uses word overlap ratio.
 */
export function detectWrongAsset(expected: string, transcribed: string): { suspicious: boolean; overlap: number } {
  const expectedTokens = new Set(tokenize(expected));
  const transcribedTokens = tokenize(transcribed);

  if (expectedTokens.size === 0 || transcribedTokens.length === 0) {
    return { suspicious: false, overlap: 0 };
  }

  let overlapCount = 0;
  for (const word of transcribedTokens) {
    if (expectedTokens.has(word)) overlapCount++;
  }

  const overlap = overlapCount / transcribedTokens.length;
  return { suspicious: overlap < 0.3, overlap: Math.round(overlap * 100) / 100 };
}
