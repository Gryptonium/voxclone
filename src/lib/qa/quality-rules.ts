/**
 * VoxClone Quality Lab — Quality Rules Engine
 *
 * Orchestrates fast QA (technical checks) and deep QA (transcription + text).
 * Produces AudioQAResult with classified issues.
 */

import { randomUUID } from 'node:crypto';
import type {
  AudioQAResult,
  QAIssue,
  QASettings,
  AudioMetrics,
  QAStatus,
} from './types';
import {
  analyzeAudio,
  classifyQAStatus,
  audioHash,
  isGenerationSpeedAnomalous,
} from './audio-analysis';
import {
  detectTruncation,
  detectRepetition,
  checkImportantTerms,
  detectWrongAsset,
} from './text-comparison';

// ---------------------------------------------------------------------------
// Fast QA: Technical analysis only
// ---------------------------------------------------------------------------

/**
 * Run fast QA on an audio buffer.
 * Checks: file validation, silence, clipping, duration, basic metrics.
 * Does NOT require ASR or transcription.
 */
export async function runFastQA(params: {
  buffer: Buffer;
  assetId: string;
  assetType: 'block' | 'lecture' | 'generation';
  expectedScript?: string;
  settings: QASettings;
  generationDurationMs?: number;
}): Promise<AudioQAResult> {
  const { buffer, assetId, assetType, expectedScript, settings, generationDurationMs } = params;

  const { metrics, issues } = await analyzeAudio(buffer, expectedScript ?? null, settings);

  // Generation speed anomaly (operational QA)
  if (generationDurationMs && metrics.durationSeconds > 0) {
    const { anomalous, ratio } = isGenerationSpeedAnomalous(metrics.durationSeconds, generationDurationMs);
    if (anomalous) {
      issues.push({
        type: 'generation-speed-anomaly',
        severity: 'info',
        message: `Generation took ${ratio}× real-time (${(generationDurationMs / 1000).toFixed(1)}s for ${metrics.durationSeconds.toFixed(1)}s audio). This is unusually slow but does not affect audio quality.`,
        confidence: 0.9,
        details: { ratio, generationDurationMs, audioDuration: metrics.durationSeconds },
      });
    }
  }

  const { status, score } = classifyQAStatus(issues);

  return {
    id: `qa-${Date.now()}-${randomUUID().slice(0, 8)}`,
    assetId,
    assetType,
    analyzedAt: new Date().toISOString(),
    status,
    score,
    issues,
    metrics,
    mode: 'fast',
    expectedScript,
  };
}

// ---------------------------------------------------------------------------
// Deep QA: Transcription + text comparison
// ---------------------------------------------------------------------------

/**
 * Run deep QA on an audio buffer, including transcription-based checks.
 * Transcription is optional — if not available, text comparison is skipped.
 */
export async function runDeepQA(params: {
  buffer: Buffer;
  assetId: string;
  assetType: 'block' | 'lecture' | 'generation';
  expectedScript: string;
  settings: QASettings;
  transcription?: string;
  glossaryTerms?: Array<{ term: string; pronunciation: string }>;
  generationDurationMs?: number;
  sectionName?: string;
  lectureName?: string;
  slideNumber?: number;
}): Promise<AudioQAResult> {
  const {
    buffer, assetId, assetType, expectedScript, settings,
    transcription, glossaryTerms, generationDurationMs,
  } = params;

  // Start with fast QA
  const fastResult = await runFastQA({
    buffer, assetId, assetType,
    expectedScript,
    settings,
    generationDurationMs,
  });

  const issues = [...fastResult.issues];
  let transcriptionResult: string | undefined;
  let wordErrorRate: number | undefined;

  // Text comparison (requires transcription)
  if (transcription) {
    transcriptionResult = transcription;

    // Truncation detection
    const truncation = detectTruncation(expectedScript, transcription);
    if (truncation.detected) {
      issues.push({
        type: 'truncation',
        severity: 'critical',
        message: `Possible truncated narration. Expected ending: "${truncation.expectedEnding}" but detected: "${truncation.actualEnding}" (${truncation.missingWords} words missing).`,
        confidence: truncation.confidence,
        details: {
          expectedEnding: truncation.expectedEnding,
          actualEnding: truncation.actualEnding,
          missingWords: truncation.missingWords,
        },
      });
    }

    // Repetition detection
    const repetition = detectRepetition(expectedScript, transcription);
    if (repetition.detected) {
      issues.push({
        type: 'repetition',
        severity: 'warning',
        message: `Possible repeated phrase detected: "${repetition.repeatedPhrase}" appears ${repetition.occurrences} times (not present in expected script).`,
        confidence: repetition.confidence,
        details: {
          phrase: repetition.repeatedPhrase,
          occurrences: repetition.occurrences,
        },
      });
    }

    // Wrong-asset detection
    const wrongAsset = detectWrongAsset(expectedScript, transcription);
    if (wrongAsset.suspicious) {
      issues.push({
        type: 'wrong-asset',
        severity: 'critical',
        message: `Audio content may not match the expected script. Only ${(wrongAsset.overlap * 100).toFixed(0)}% word overlap.`,
        confidence: 0.8,
        details: { overlap: wrongAsset.overlap },
      });
    }

    // Pronunciation / glossary check
    if (settings.checkPronunciation && glossaryTerms && glossaryTerms.length > 0) {
      const termResults = checkImportantTerms(expectedScript, transcription, glossaryTerms);
      for (const result of termResults) {
        if (result.inExpected && result.possibleMispronunciation) {
          issues.push({
            type: 'pronunciation-review',
            severity: 'warning',
            message: `PRONUNCIATION REVIEW: Term "${result.term}" appears in the script but may not have been spoken correctly in the audio.`,
            confidence: 0.6,
            details: { term: result.term, inTranscription: result.inTranscription },
          });
        }
      }
    }
  } else {
    // No transcription available — flag it for deep QA later
    issues.push({
      type: 'transcription-mismatch',
      severity: 'info',
      message: 'Transcription not available. Deep text comparison requires ASR.',
      confidence: 1.0,
    });
  }

  const { status, score } = classifyQAStatus(issues);

  return {
    ...fastResult,
    id: `qa-deep-${Date.now()}-${randomUUID().slice(0, 8)}`,
    issues,
    status,
    score,
    mode: 'deep',
    transcription: transcriptionResult,
    wordErrorRate,
  };
}

// ---------------------------------------------------------------------------
// QA Summary for course-level view
// ---------------------------------------------------------------------------

export function computeQASummary(results: AudioQAResult[]) {
  let passed = 0;
  let review = 0;
  let critical = 0;
  let failed = 0;
  let accepted = 0;
  let pending = 0;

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
    } else {
      pending++;
    }
  }

  return {
    totalAssets: results.length,
    passed,
    review,
    critical,
    failed,
    accepted,
    pending,
    results,
  };
}
