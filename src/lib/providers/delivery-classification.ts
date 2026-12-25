import type { ProviderCapabilities } from './capabilities';
import type { DirectorSegment, DirectorOverall } from '@/lib/director/types';

export type FieldClassification = 'SUPPORTED' | 'MAPPED' | 'SEMANTIC_ONLY' | 'IGNORED';

export function classificationLabel(c: FieldClassification): string {
  switch (c) {
    case 'SUPPORTED': return 'Applied';
    case 'MAPPED': return 'Mapped to engine control';
    case 'SEMANTIC_ONLY': return 'Semantic guidance';
    case 'IGNORED': return 'Not applied by this engine';
  }
}

export function classificationCompact(c: FieldClassification): string {
  switch (c) {
    case 'SUPPORTED': return 'Applied';
    case 'MAPPED': return 'Mapped';
    case 'SEMANTIC_ONLY': return 'Semantic';
    case 'IGNORED': return 'Not applied';
  }
}

export function isExecuted(c: FieldClassification): boolean {
  return c === 'SUPPORTED' || c === 'MAPPED';
}

export function classifyOverallSpeed(caps: ProviderCapabilities): FieldClassification {
  return caps.speedControl ? 'SUPPORTED' : 'IGNORED';
}

export function classifyOverallExaggeration(caps: ProviderCapabilities): FieldClassification {
  return caps.exaggeration ? 'SUPPORTED' : 'IGNORED';
}

export function classifyOverallCfgWeight(caps: ProviderCapabilities): FieldClassification {
  return caps.cfgWeight ? 'SUPPORTED' : 'IGNORED';
}

export function classifyOverallStyle(): FieldClassification {
  return 'SEMANTIC_ONLY';
}

export function classifyOverallPace(): FieldClassification {
  return 'SEMANTIC_ONLY';
}

export function classifyOverallEnergy(caps: ProviderCapabilities): FieldClassification {
  return caps.exaggeration ? 'MAPPED' : 'SEMANTIC_ONLY';
}

export function classifyOverallExpressiveness(caps: ProviderCapabilities): FieldClassification {
  return caps.exaggeration ? 'MAPPED' : 'SEMANTIC_ONLY';
}

export function classifySegmentTone(): FieldClassification {
  return 'SEMANTIC_ONLY';
}

export function classifySegmentSpeed(caps: ProviderCapabilities): FieldClassification {
  return caps.speedControl ? 'SUPPORTED' : 'IGNORED';
}

export function classifySegmentEnergy(caps: ProviderCapabilities): FieldClassification {
  return caps.exaggeration ? 'MAPPED' : 'SEMANTIC_ONLY';
}

export function classifySegmentEmphasis(): FieldClassification {
  return 'SEMANTIC_ONLY';
}

export function classifySegmentPause(): FieldClassification {
  return 'SEMANTIC_ONLY';
}

export function classifySegmentExaggeration(caps: ProviderCapabilities): FieldClassification {
  return caps.exaggeration ? 'SUPPORTED' : 'IGNORED';
}

export function classifySegmentCfgWeight(caps: ProviderCapabilities): FieldClassification {
  return caps.cfgWeight ? 'SUPPORTED' : 'IGNORED';
}

export function classifySegmentPitch(caps: ProviderCapabilities): FieldClassification {
  return caps.pitchShift ? 'SUPPORTED' : 'IGNORED';
}

export function classifyOverallFields(
  caps: ProviderCapabilities,
): Record<keyof DirectorOverall, FieldClassification> {
  return {
    style: classifyOverallStyle(),
    pace: classifyOverallPace(),
    energy: classifyOverallEnergy(caps),
    expressiveness: classifyOverallExpressiveness(caps),
    exaggeration: classifyOverallExaggeration(caps),
    cfgWeight: classifyOverallCfgWeight(caps),
    speed: classifyOverallSpeed(caps),
  };
}

export function classifySegmentFields(
  caps: ProviderCapabilities,
): Record<keyof DirectorSegment, FieldClassification> {
  return {
    id: 'SEMANTIC_ONLY',
    text: 'SEMANTIC_ONLY',
    purpose: 'SEMANTIC_ONLY',
    tone: classifySegmentTone(),
    speed: classifySegmentSpeed(caps),
    energy: classifySegmentEnergy(caps),
    emphasis: classifySegmentEmphasis(),
    pauseAfterMs: classifySegmentPause(),
    exaggeration: classifySegmentExaggeration(caps),
    cfgWeight: classifySegmentCfgWeight(caps),
    status: 'SEMANTIC_ONLY',
    audioUrl: 'SEMANTIC_ONLY',
    audioDuration: 'SEMANTIC_ONLY',
    generationTimeMs: 'SEMANTIC_ONLY',
    generationError: 'SEMANTIC_ONLY',
    previousPurpose: 'SEMANTIC_ONLY',
    nextPurpose: 'SEMANTIC_ONLY',
    isContinuation: 'SEMANTIC_ONLY',
    paragraphPosition: 'SEMANTIC_ONLY',
    rationale: 'SEMANTIC_ONLY',
    confidence: 'SEMANTIC_ONLY',
  };
}

export interface DeliveryMappingSummary {
  applied: string[];
  mapped: string[];
  semantic: string[];
  ignored: string[];
}

export function buildMappingSummary(
  overall: DirectorOverall,
  segment: DirectorSegment,
  caps: ProviderCapabilities,
): DeliveryMappingSummary {
  const overallClass = classifyOverallFields(caps);
  const segmentClass = classifySegmentFields(caps);
  const applied: string[] = [];
  const mapped: string[] = [];
  const semantic: string[] = [];
  const ignored: string[] = [];
  for (const [key, classification] of Object.entries(overallClass)) {
    const label = friendlyFieldLabel(key as string);
    if (classification === 'SUPPORTED') applied.push(label);
    else if (classification === 'MAPPED') mapped.push(label);
    else if (classification === 'SEMANTIC_ONLY') semantic.push(label);
    else if (classification === 'IGNORED') ignored.push(label);
  }
  const segmentFields: Array<{ key: keyof DirectorSegment; label: string }> = [
    { key: 'tone', label: 'Tone' },
    { key: 'speed', label: 'Speed' },
    { key: 'energy', label: 'Energy' },
    { key: 'emphasis', label: 'Emphasis' },
    { key: 'pauseAfterMs', label: 'Pause' },
    { key: 'exaggeration', label: 'Exaggeration' },
    { key: 'cfgWeight', label: 'CFG Weight' },
  ];
  for (const { key, label } of segmentFields) {
    const classification = segmentClass[key];
    if (classification === 'SUPPORTED') applied.push(label);
    else if (classification === 'MAPPED') mapped.push(label);
    else if (classification === 'SEMANTIC_ONLY') semantic.push(label);
    else if (classification === 'IGNORED') ignored.push(label);
  }
  return { applied, mapped, semantic, ignored };
}

function friendlyFieldLabel(key: string): string {
  const map: Record<string, string> = {
    style: 'Style',
    pace: 'Pace',
    energy: 'Energy',
    expressiveness: 'Expressiveness',
    exaggeration: 'Exaggeration',
    cfgWeight: 'CFG Weight',
    speed: 'Speed',
    tone: 'Tone',
    emphasis: 'Emphasis',
    pauseAfterMs: 'Pause',
  };
  return map[key] ?? key;
}
