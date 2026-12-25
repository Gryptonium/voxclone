/**
 * VoxClone Director — Semantic-to-delivery-controls mapping layer.
 *
 * Phase 7: Ollama understands semantics; this layer maps semantic intent
 * to supported delivery controls. Ollama never knows about engine internals.
 */

import type { DirectorSegment, DirectorOverall, SegmentPurpose } from './types';

// ---------------------------------------------------------------------------
// Semantic delivery model (what Ollama returns)
// ---------------------------------------------------------------------------

export interface SemanticOverall {
  style: string;
  pace: string;
  energy: string;
  expressiveness: string;
}

export interface SemanticSegment {
  text: string;
  purpose: SegmentPurpose;
  tone: string;
  speed: string;        // 'very-slow' | 'slow' | 'medium-slow' | 'medium' | 'medium-fast' | 'fast'
  energy: string;       // 'low' | 'medium-low' | 'medium' | 'medium-high' | 'high'
  emphasis: string[];
  pauseAfterMs: number;
  rationale?: string;
  confidence?: number;
}

export interface SemanticDelivery {
  overall: SemanticOverall;
  segments: SemanticSegment[];
}

// ---------------------------------------------------------------------------
// Speed mapping: semantic → numeric
// ---------------------------------------------------------------------------

const SPEED_MAP: Record<string, number> = {
  'very-slow': 0.75,
  'slow': 0.85,
  'medium-slow': 0.92,
  'medium': 1.0,
  'medium-fast': 1.08,
  'fast': 1.2,
};

function mapSpeed(speed: string, baseSpeed: number): number {
  const mapped = SPEED_MAP[speed.toLowerCase()];
  if (mapped !== undefined) return clamp(mapped * (baseSpeed / 1.0), 0.7, 1.3);
  // Try numeric parse
  const num = parseFloat(speed);
  if (Number.isFinite(num)) return clamp(num, 0.7, 1.3);
  return baseSpeed;
}

// ---------------------------------------------------------------------------
// Energy mapping: semantic → exaggeration + energy label
// ---------------------------------------------------------------------------

const ENERGY_EXAGGERATION_MAP: Record<string, number> = {
  'low': 0.25,
  'medium-low': 0.35,
  'medium': 0.5,
  'medium-high': 0.65,
  'high': 0.8,
};

const ENERGY_LABEL_MAP: Record<string, string> = {
  'low': 'Low',
  'medium-low': 'Medium-Low',
  'medium': 'Medium',
  'medium-high': 'Medium-High',
  'high': 'High',
};

function mapExaggeration(energy: string, baseExaggeration: number): number {
  const mapped = ENERGY_EXAGGERATION_MAP[energy.toLowerCase()];
  return mapped !== undefined ? clamp(mapped, 0, 1) : baseExaggeration;
}

function mapEnergyLabel(energy: string): string {
  return ENERGY_LABEL_MAP[energy.toLowerCase()] ?? 'Medium';
}

// ---------------------------------------------------------------------------
// CFG Weight mapping: purpose + energy → voice guidance
// ---------------------------------------------------------------------------

function mapCfgWeight(purpose: SegmentPurpose, energy: string, baseCfgWeight: number): number {
  let adjustment = 0;

  // Technical/definition segments should follow the reference voice more closely
  if (purpose === 'technical-term' || purpose === 'technical-concept' || purpose === 'definition') {
    adjustment += 0.1;
  }
  // Key concepts: moderate guidance
  if (purpose === 'key-concept') {
    adjustment += 0.05;
  }
  // Transitions: less guidance (more freedom)
  if (purpose === 'transition') {
    adjustment -= 0.05;
  }
  // High energy → slightly less guidance (more natural variation)
  if (energy.toLowerCase() === 'high') {
    adjustment -= 0.05;
  }

  return clamp(baseCfgWeight + adjustment, 0, 1);
}

// ---------------------------------------------------------------------------
// Pause mapping: semantic pause → milliseconds
// ---------------------------------------------------------------------------

function mapPause(pauseMs: number, purpose: SegmentPurpose, isLast: boolean): number {
  if (isLast) return 0;
  // Clamp to reasonable range
  return clamp(Math.round(pauseMs), 0, 2000);
}

// ---------------------------------------------------------------------------
// Emphasis mapping: ensure valid engine-relevant emphasis
// ---------------------------------------------------------------------------

function mapEmphasis(emphasis: string[]): string[] {
  // Filter and deduplicate, keeping max 5 emphasis terms
  return [...new Set(emphasis.filter((e) => e.trim().length > 0))].slice(0, 5);
}

// ---------------------------------------------------------------------------
// Overall mapping
// ---------------------------------------------------------------------------

function mapOverall(semantic: SemanticOverall, preset?: { defaults: { exaggeration: number; cfgWeight: number; speed: number } }): DirectorOverall {
  const baseSpeed = preset?.defaults.speed ?? 1.0;
  const baseExaggeration = preset?.defaults.exaggeration ?? 0.5;
  const baseCfgWeight = preset?.defaults.cfgWeight ?? 0.5;

  const pace = mapSpeed(semantic.pace, baseSpeed);
  const exaggeration = mapExaggeration(semantic.expressiveness, baseExaggeration);

  return {
    style: semantic.style,
    pace: resolvePaceLabel(pace),
    energy: mapEnergyLabel(semantic.energy),
    expressiveness: resolveExpressivenessLabel(exaggeration),
    exaggeration,
    cfgWeight: baseCfgWeight,
    speed: pace,
  };
}

function resolvePaceLabel(speed: number): string {
  if (speed <= 0.8) return 'Slow';
  if (speed <= 0.95) return 'Medium-Slow';
  if (speed <= 1.05) return 'Medium';
  if (speed <= 1.15) return 'Medium-Fast';
  return 'Fast';
}

function resolveExpressivenessLabel(exaggeration: number): string {
  if (exaggeration <= 0.2) return 'Reserved';
  if (exaggeration <= 0.4) return 'Subtle';
  if (exaggeration <= 0.6) return 'Natural';
  if (exaggeration <= 0.8) return 'Expressive';
  return 'Very Expressive';
}

// ---------------------------------------------------------------------------
// Clamp helper
// ---------------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

// ---------------------------------------------------------------------------
// Main mapping function
// ---------------------------------------------------------------------------

/**
 * Map a full SemanticDelivery (Ollama output) into a complete DirectorSegment[]
 * array with engine-compatible delivery controls.
 *
 * Ollama never sees engine parameters — this is the only place they are resolved.
 */
export function mapSemanticDelivery(
  semantic: SemanticDelivery,
  preset?: { defaults: { exaggeration: number; cfgWeight: number; speed: number } },
): { overall: DirectorOverall; segments: DirectorSegment[] } {
  const baseExaggeration = preset?.defaults.exaggeration ?? 0.5;
  const baseCfgWeight = preset?.defaults.cfgWeight ?? 0.5;
  const baseSpeed = preset?.defaults.speed ?? 1.0;

  const overall = mapOverall(semantic.overall, preset);

  const segments: DirectorSegment[] = semantic.segments.map((seg, i) => {
    const speed = mapSpeed(seg.speed, baseSpeed);
    const exaggeration = mapExaggeration(seg.energy, baseExaggeration);
    const cfgWeight = mapCfgWeight(seg.purpose, seg.energy, baseCfgWeight);
    const pauseAfterMs = mapPause(seg.pauseAfterMs, seg.purpose, i === semantic.segments.length - 1);

    return {
      id: i + 1,
      text: seg.text,
      purpose: seg.purpose,
      tone: seg.tone,
      speed,
      energy: mapEnergyLabel(seg.energy),
      emphasis: mapEmphasis(seg.emphasis),
      pauseAfterMs,
      exaggeration,
      cfgWeight,
      status: 'pending' as const,
      rationale: seg.rationale,
      confidence: seg.confidence,
      previousPurpose: i > 0 ? semantic.segments[i - 1].purpose : null,
      nextPurpose: i < semantic.segments.length - 1 ? semantic.segments[i + 1].purpose : null,
      isContinuation: i > 0 && isContinuationCheck(semantic.segments[i - 1].text, seg.text),
      paragraphPosition: 0, // Will be computed by the caller
    };
  });

  return { overall, segments };
}

/** Heuristic: check if two segments are likely continuations of the same sentence. */
function isContinuationCheck(prevText: string, currentText: string): boolean {
  // If previous doesn't end with sentence-ending punctuation, likely a continuation
  const prevEndsWithSentence = /[.!?]\s*$/.test(prevText.trim());
  return !prevEndsWithSentence;
}

// ---------------------------------------------------------------------------
// Validation helpers for Ollama output
// ---------------------------------------------------------------------------

const VALID_PURPOSES = new Set<string>([
  'introduction', 'welcome', 'explanation', 'definition', 'technical-concept',
  'key-concept', 'technical-term', 'example', 'comparison', 'question',
  'warning', 'instruction', 'transition', 'summary', 'conclusion',
  'call-to-action', 'motivational', 'general',
]);

const VALID_SPEEDS = new Set(Object.keys(SPEED_MAP));
const VALID_ENERGIES = new Set(Object.keys(ENERGY_EXAGGERATION_MAP));

/** Validate a raw Ollama Director response against the expected schema. */
export function validateDirectorResponse(raw: unknown): SemanticDelivery | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;

  // Validate overall — accept any strings, normalization happens downstream
  const overall = obj.overall;
  if (typeof overall !== 'object' || overall === null) return null;
  const o = overall as Record<string, unknown>;
  if (typeof o.style !== 'string') {
    return null;
  }
  // Pace/energy/expressiveness: accept any string (normalization in mapSemanticDelivery)
  if (typeof o.pace !== 'string') (o as Record<string, string>).pace = 'medium';
  if (typeof o.energy !== 'string') (o as Record<string, string>).energy = 'medium';
  if (typeof o.expressiveness !== 'string') (o as Record<string, string>).expressiveness = 'medium';

  // Validate segments array
  const segments = obj.segments;
  if (!Array.isArray(segments) || segments.length === 0) return null;

  const validatedSegments: SemanticSegment[] = [];

  for (const seg of segments) {
    if (typeof seg !== 'object' || seg === null) return null;
    const s = seg as Record<string, unknown>;

    if (typeof s.text !== 'string' || s.text.trim().length === 0) return null;
    if (typeof s.tone !== 'string') return null;
    if (typeof s.speed !== 'string' && typeof s.speed !== 'number') return null;

    // Normalize purpose — accept verbose descriptions
    let purposeStr = typeof s.purpose === 'string' ? normalizePurposeString(s.purpose) : 'general';
    if (!VALID_PURPOSES.has(purposeStr)) purposeStr = 'general';

    // Normalize speed
    let speedStr: string;
    if (typeof s.speed === 'number') {
      // Convert numeric to semantic label
      if (s.speed <= 0.8) speedStr = 'very-slow';
      else if (s.speed <= 0.9) speedStr = 'slow';
      else if (s.speed <= 0.96) speedStr = 'medium-slow';
      else if (s.speed <= 1.04) speedStr = 'medium';
      else if (s.speed <= 1.12) speedStr = 'medium-fast';
      else speedStr = 'fast';
    } else {
      speedStr = normalizeSpeedString(s.speed) ?? 'medium';
    }

    // Energy — accept verbose descriptions
    let energyStr = typeof s.energy === 'string' ? normalizeEnergyString(s.energy) ?? 'medium' : 'medium';

    // Emphasis
    const emphasis = Array.isArray(s.emphasis) ? s.emphasis.filter((e) => typeof e === 'string') : [];

    // Pause
    const pauseAfterMs = typeof s.pauseAfterMs === 'number' ? s.pauseAfterMs :
                         typeof s.pause_after_ms === 'number' ? s.pause_after_ms : 300;

    // Optional fields
    const rationale = typeof s.rationale === 'string' ? s.rationale : undefined;
    const confidence = typeof s.confidence === 'number' ? s.confidence : undefined;

    validatedSegments.push({
      text: s.text.trim(),
      purpose: purposeStr as SegmentPurpose,
      tone: s.tone,
      speed: speedStr,
      energy: energyStr.toLowerCase(),
      emphasis,
      pauseAfterMs: clamp(Math.round(pauseAfterMs), 0, 2000),
      rationale,
      confidence: confidence !== undefined ? clamp(confidence, 0, 1) : undefined,
    });
  }

  return {
    overall: {
      style: String(o.style),
      pace: String(o.pace),
      energy: String(o.energy),
      expressiveness: String(o.expressiveness),
    },
    segments: validatedSegments,
  };
}

function normalizeSpeedString(s: string): string | null {
  const lower = s.toLowerCase().trim();
  // Verbose descriptions from models
  if (/very\s*slow|extremely\s*slow|deliberate|unhurried/.test(lower)) return 'very-slow';
  if (/slower|slightly\s*slow|a\s*little\s*slow|lower\s*than/.test(lower)) return 'slow';
  if (/medium\s*slow|moderate.*slow|moderate|moderate\s+pace/.test(lower)) return 'medium-slow';
  if (/medium|normal|standard|natural|steady|average/.test(lower)) return 'medium';
  if (/medium\s*fast|slightly\s*fast|a\s*little\s*fast/.test(lower)) return 'medium-fast';
  if (/fast|quick|rapid|brisk|upbeat/.test(lower)) return 'fast';
  // Try numeric
  const num = parseFloat(s);
  if (Number.isFinite(num)) {
    if (num <= 0.8) return 'very-slow';
    if (num <= 0.9) return 'slow';
    if (num <= 0.96) return 'medium-slow';
    if (num <= 1.04) return 'medium';
    if (num <= 1.12) return 'medium-fast';
    return 'fast';
  }
  return 'medium'; // fallback for unparseable strings
}

function normalizeEnergyString(s: string): string | null {
  const lower = s.toLowerCase().trim();
  if (/very\s*high|very\s*energetic|intense|passionate/.test(lower)) return 'high';
  if (/high|energetic|confident|engaging|lively|vibrant/.test(lower)) return 'high';
  if (/medium\s*high|moderately\s*high|above\s*average/.test(lower)) return 'medium-high';
  if (/medium|moderate|balanced|calm|steady|measured|controlled|deliberate|natural|clear/.test(lower)) return 'medium';
  if (/medium\s*low|moderately\s*low/.test(lower)) return 'medium-low';
  if (/low|relaxed|gentle|soft/.test(lower)) return 'low';
  return 'medium'; // fallback for unparseable strings
}

function normalizePurposeString(s: string): string {
  const lower = s.toLowerCase().trim();
  // Verbose purpose descriptions from models -> valid purpose enum
  if (/welcome|greeting|connection|continuity|opening|intro/.test(lower)) return 'introduction';
  if (/explain|elaborat|clarif|describ|detail|discuss|overview|describe/.test(lower)) return 'explanation';
  if (/defin|defining|meaning|definition/.test(lower)) return 'definition';
  if (/technical|concept|term|terminolog|jargon|specialized|expertise/.test(lower)) return 'technical-concept';
  if (/key|important|critical|essential|core|main|primary/.test(lower)) return 'key-concept';
  if (/example|instance|illustrat|demonstrat|scenario|case/.test(lower)) return 'example';
  if (/compar|contrast|versus|difference|similar/.test(lower)) return 'comparison';
  if (/question|inquir|wonder|curious/.test(lower)) return 'question';
  if (/warn|caution|alert|danger|important.*note/.test(lower)) return 'warning';
  if (/instruct|direct|guid|step|how.to|action/.test(lower)) return 'instruction';
  if (/transition|shift|connect|bridge|move|turn|now|next/.test(lower)) return 'transition';
  if (/summar|recap|review|brief|overview.*conclu/.test(lower)) return 'summary';
  if (/conclu|close|wrap|final|ending|last/.test(lower)) return 'conclusion';
  if (/call.to.action|motivat|inspir|encourag|empower/.test(lower)) return 'call-to-action';
  if (/motivat|inspir|encourag|uplift/.test(lower)) return 'motivational';
  return 'general';
}
