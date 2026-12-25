/**
 * VoxClone Director — deterministic script analyzer.
 *
 * Analyzes a narration script without any cloud AI. Uses sentence boundaries,
 * punctuation, paragraph structure, and keyword patterns to create reasonable
 * segments with delivery characteristics.
 *
 * Future: Ollama can replace this with smarter analysis, but the deterministic
 * analyzer remains as fallback.
 */

import type {
  DeliveryPlan,
  DirectorOverall,
  DirectorSegment,
  DirectorPreset,
  SegmentPurpose,
} from './types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Split text into sentences, preserving punctuation. */
function splitSentences(text: string): string[] {
  // Split on sentence-ending punctuation followed by space or end.
  // Keeps the punctuation with the sentence.
  const raw = text.match(/[^.!?]+[.!?]+[\s]*/g) ?? [text];
  return raw.map((s) => s.trim()).filter(Boolean);
}

/** Detect if text looks like a technical term or acronym. */
function isTechnicalTerm(text: string): boolean {
  // Acronyms: 2+ uppercase letters (AI, CPU, NATO)
  if (/\b[A-Z]{2,}\b/.test(text)) return true;
  // Mixed case: iPhone, PowerPoint
  if (/\b[A-Z][a-z]+[A-Z]/.test(text)) return true;
  // Common technical prefixes
  if (/\b(machine learning|deep learning|neural network|artificial intelligence|cybersecurity|data science|cloud computing|natural language)\b/i.test(text)) return true;
  return false;
}

/** Detect segment purpose from sentence text and position. */
function detectPurpose(
  sentence: string,
  index: number,
  totalSentences: number,
  fullText: string
): SegmentPurpose {
  const lower = sentence.toLowerCase();

  // First sentence is likely introduction
  if (index === 0 && totalSentences > 2) return 'introduction';

  // Last sentence is likely conclusion
  if (index === totalSentences - 1 && totalSentences > 2) return 'conclusion';

  // Questions
  if (/\?\s*$/.test(sentence.trim())) return 'question';

  // Warnings
  if (/\b(warning|caution|important|note|be careful|do not|never|always)\b/i.test(lower)) return 'warning';

  // Transitions
  if (/\b(now|next|let's|moving on|turning to| switching|however|but|so|therefore|in addition|furthermore|moreover|also|additionally)\b/i.test(lower)) return 'transition';

  // Examples
  if (/\b(for example|for instance|such as|like|e\.g\.|specifically|consider|imagine)\b/i.test(lower)) return 'example';

  // Key concepts (statements with important-sounding words)
  if (/\b(key|important|fundamental|essential|critical|core|main|primary|primary|central)\b/i.test(lower)) return 'key-concept';

  // Technical terms
  if (isTechnicalTerm(sentence)) return 'technical-term';

  // Summary
  if (/\b(in summary|to summarize|briefly|in short|overall|the takeaway)\b/i.test(lower)) return 'summary';

  // Explanations (longer sentences with explanatory language)
  if (sentence.length > 80 && /\b(this means|this is because|which means|in other words|essentially|basically)\b/i.test(lower)) return 'explanation';

  return 'general';
}

/** Detect tone from purpose and content. */
function detectTone(purpose: SegmentPurpose, sentence: string): string {
  switch (purpose) {
    case 'introduction': return 'welcoming';
    case 'explanation': return 'explanatory';
    case 'key-concept': return 'emphatic';
    case 'technical-term': return 'precise';
    case 'example': return 'illustrative';
    case 'question': return 'engaging';
    case 'warning': return 'serious';
    case 'transition': return 'connective';
    case 'summary': return 'recap';
    case 'conclusion': return 'closing';
    default: return 'neutral';
  }
}

/** Compute speed adjustment based on purpose and content. */
function computeSpeed(purpose: SegmentPurpose, sentence: string, baseSpeed: number): number {
  let adjustment = 0;

  // Technical terms: slow down
  if (purpose === 'technical-term' || purpose === 'key-concept') {
    adjustment -= 0.08;
  }

  // Transitions: slightly faster
  if (purpose === 'transition') {
    adjustment += 0.05;
  }

  // Questions: slightly slower for engagement
  if (purpose === 'question') {
    adjustment -= 0.03;
  }

  // Longer sentences: slightly slower
  if (sentence.length > 120) {
    adjustment -= 0.05;
  }

  // Short punchy sentences: slightly faster
  if (sentence.length < 40) {
    adjustment += 0.03;
  }

  return Math.round(Math.max(0.7, Math.min(1.3, baseSpeed + adjustment)) * 100) / 100;
}

/** Compute energy level from purpose. */
function computeEnergy(purpose: SegmentPurpose): string {
  switch (purpose) {
    case 'introduction': return 'Medium';
    case 'explanation': return 'Medium-Low';
    case 'key-concept': return 'Medium-High';
    case 'technical-term': return 'Medium';
    case 'example': return 'Medium';
    case 'question': return 'Medium-High';
    case 'warning': return 'High';
    case 'transition': return 'Low';
    case 'summary': return 'Medium';
    case 'conclusion': return 'Medium';
    default: return 'Medium';
  }
}

/** Extract emphasis candidates from sentence. */
function extractEmphasis(sentence: string): string[] {
  const emphasis: string[] = [];

  // Quoted text
  const quoted = sentence.match(/"([^"]+)"/g);
  if (quoted) emphasis.push(...quoted.map((q) => q.replace(/"/g, '')));

  // Capitalized words (not start of sentence)
  const words = sentence.split(/\s+/);
  for (let i = 1; i < words.length; i++) {
    const w = words[i].replace(/[^a-zA-Z]/g, '');
    if (w.length > 2 && /^[A-Z][a-z]/.test(w) && !/^(The|This|That|These|Those|When|Where|How|What|Why|Which|Who|But|And|Or|For|Nor|Yet|So)$/.test(w)) {
      emphasis.push(w);
    }
  }

  // Technical terms
  const techTerms = sentence.match(/\b[A-Z]{2,}\b/g);
  if (techTerms) emphasis.push(...techTerms);

  // Deduplicate
  return [...new Set(emphasis)].slice(0, 3);
}

/** Compute pause after segment based on purpose and position. */
function computePause(purpose: SegmentPurpose, isLast: boolean): number {
  if (isLast) return 0;

  switch (purpose) {
    case 'introduction': return 400;
    case 'key-concept': return 500;
    case 'technical-term': return 350;
    case 'question': return 600;
    case 'warning': return 450;
    case 'transition': return 250;
    case 'summary': return 400;
    case 'conclusion': return 0;
    case 'explanation': return 300;
    case 'example': return 350;
    default: return 300;
  }
}

// ---------------------------------------------------------------------------
// Rationale helpers
// ---------------------------------------------------------------------------

/** Generate a concise rationale string for deterministic analysis. */
function deterministicRationale(purpose: SegmentPurpose): string {
  switch (purpose) {
    case 'introduction': return 'Opening — natural welcoming pace.';
    case 'welcome': return 'Welcome — warm and inviting.';
    case 'explanation': return 'Explanation — clear and measured.';
    case 'definition': return 'Definition — slower for clarity.';
    case 'technical-concept': return 'Technical concept — deliberate pacing.';
    case 'key-concept': return 'Key concept — emphasized delivery.';
    case 'technical-term': return 'Technical term — precise articulation.';
    case 'example': return 'Example — illustrative tone.';
    case 'comparison': return 'Comparison — balanced delivery.';
    case 'question': return 'Question — engaging and reflective.';
    case 'warning': return 'Warning — controlled and deliberate.';
    case 'instruction': return 'Instruction — clear and direct.';
    case 'transition': return 'Transition — smooth connective.';
    case 'summary': return 'Summary — confident recap.';
    case 'conclusion': return 'Conclusion — measured closure.';
    case 'call-to-action': return 'Call to action — encouraging.';
    case 'motivational': return 'Motivational — inspiring energy.';
    default: return 'General — natural delivery.';
  }
}

// ---------------------------------------------------------------------------
// Main analysis function
// ---------------------------------------------------------------------------

export function analyzeScript(
  script: string,
  deliveryInstructions: string,
  preset?: DirectorPreset
): DeliveryPlan {
  const baseSpeed = preset?.defaults.speed ?? 1.0;
  const baseExaggeration = preset?.defaults.exaggeration ?? 0.5;
  const baseCfgWeight = preset?.defaults.cfgWeight ?? 0.5;

  // Split into paragraphs first, then sentences
  const paragraphs = script.split(/\n\n+/).filter((p) => p.trim());
  const allSentences: { text: string; paragraphIndex: number }[] = [];

  for (let pi = 0; pi < paragraphs.length; pi++) {
    const sents = splitSentences(paragraphs[pi]);
    for (const s of sents) {
      allSentences.push({ text: s, paragraphIndex: pi });
    }
  }

  const totalSentences = allSentences.length;

  // Pre-compute all purposes for continuity metadata
  const purposes = allSentences.map((item, i) =>
    detectPurpose(item.text, i, totalSentences, script)
  );

  // Build segments
  const segments: DirectorSegment[] = allSentences.map((item, i) => {
    const purpose = purposes[i];
    const tone = detectTone(purpose, item.text);
    const speed = computeSpeed(purpose, item.text, baseSpeed);
    const energy = computeEnergy(purpose);
    const emphasis = extractEmphasis(item.text);
    const pauseAfterMs = computePause(purpose, i === totalSentences - 1);

    return {
      id: i + 1,
      text: item.text,
      purpose,
      tone,
      speed,
      energy,
      emphasis,
      pauseAfterMs,
      exaggeration: purpose === 'key-concept' || purpose === 'introduction'
        ? Math.min(1, baseExaggeration + 0.1)
        : purpose === 'transition'
          ? Math.max(0, baseExaggeration - 0.1)
          : baseExaggeration,
      cfgWeight: purpose === 'technical-term'
        ? Math.min(1, baseCfgWeight + 0.1)
        : baseCfgWeight,
      status: 'pending',
      // Continuity metadata
      previousPurpose: i > 0 ? purposes[i - 1] : null,
      nextPurpose: i < totalSentences - 1 ? purposes[i + 1] : null,
      isContinuation: i > 0 && item.paragraphIndex === allSentences[i - 1].paragraphIndex,
      paragraphPosition: allSentences.filter(
        (s, j) => j <= i && s.paragraphIndex === item.paragraphIndex
      ).length - 1,
      rationale: deterministicRationale(purpose),
    };
  });

  // Overall delivery characteristics
  const overall: DirectorOverall = {
    style: resolveStyleFromInstructions(deliveryInstructions, preset),
    pace: resolvePaceFromSpeed(baseSpeed),
    energy: 'Balanced',
    expressiveness: resolveExpressiveness(baseExaggeration),
    exaggeration: baseExaggeration,
    cfgWeight: baseCfgWeight,
    speed: baseSpeed,
  };

  // Estimate duration (rough: ~150 words per minute at 1x speed)
  const wordCount = script.split(/\s+/).length;
  const estimatedDurationSeconds = Math.round((wordCount / 150) * 60 / baseSpeed);

  return {
    id: `plan-${Date.now()}`,
    createdAt: new Date().toISOString(),
    script,
    deliveryInstructions,
    overall,
    segments,
    estimatedDurationSeconds,
    engine: 'deterministic',
    modelUsed: 'deterministic-v1',
  };
}

// ---------------------------------------------------------------------------
// Resolution helpers
// ---------------------------------------------------------------------------

function resolveStyleFromInstructions(instructions: string, preset?: DirectorPreset): string {
  if (preset) return preset.name;

  const lower = instructions.toLowerCase();
  if (/professional|instructor/.test(lower)) return 'Professional Instructor';
  if (/educational|teach/.test(lower)) return 'Educational';
  if (/conversational|casual/.test(lower)) return 'Conversational';
  if (/documentary|narrat/.test(lower)) return 'Documentary';
  if (/calm|relax|gentle/.test(lower)) return 'Calm Explainer';
  if (/energetic|lively|excit/.test(lower)) return 'Energetic Presenter';
  if (/authoritative|command/.test(lower)) return 'Authoritative';
  if (/story|narrat/.test(lower)) return 'Storytelling';
  return 'Custom';
}

function resolvePaceFromSpeed(speed: number): string {
  if (speed <= 0.8) return 'Slow';
  if (speed <= 0.95) return 'Medium-Slow';
  if (speed <= 1.05) return 'Medium';
  if (speed <= 1.15) return 'Medium-Fast';
  return 'Fast';
}

function resolveExpressiveness(exaggeration: number): string {
  if (exaggeration <= 0.2) return 'Reserved';
  if (exaggeration <= 0.4) return 'Subtle';
  if (exaggeration <= 0.6) return 'Natural';
  if (exaggeration <= 0.8) return 'Expressive';
  return 'Very Expressive';
}
