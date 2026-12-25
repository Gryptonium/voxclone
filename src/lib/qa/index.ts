/**
 * VoxClone Quality Lab — Public API
 */

export * from './types';
export { runFastQA, runDeepQA, computeQASummary } from './quality-rules';
export { extractAudioMetrics, audioHash, classifyQAStatus } from './audio-analysis';
export {
  normalizeText,
  tokenize,
  wordErrorRate,
  detectTruncation,
  detectRepetition,
  checkImportantTerms,
  detectWrongAsset,
} from './text-comparison';
export {
  saveQAResult,
  loadQAResult,
  loadAllQAResults,
  deleteQAResult,
  loadQASettings,
  saveQASettings,
  loadQACache,
  saveQACache,
  generateQAReport,
  type QAReport,
} from './persistence';
