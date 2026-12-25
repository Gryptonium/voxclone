/**
 * Capability-aware Director display tests.
 *
 * Verifies that the Director presentation layer correctly classifies delivery
 * fields per engine, that engine switching does not mutate the DeliveryPlan,
 * and that the UI classification matches the actual backend mapping.
 */

import { describe, it, expect } from 'vitest';
import { capabilitiesForEngine, mapDeliveryToProvider } from '../src/lib/providers/capabilities';
import {
  classifyOverallFields,
  classifySegmentFields,
  classifyOverallSpeed,
  classifySegmentSpeed,
  classifyOverallEnergy,
  classifySegmentEnergy,
  classifyOverallExaggeration,
  classifySegmentExaggeration,
  classifyOverallCfgWeight,
  classifySegmentCfgWeight,
  classifySegmentTone,
  classifySegmentPause,
  classifySegmentEmphasis,
  classifyOverallStyle,
  classifyOverallPace,
  classifyOverallExpressiveness,
  classificationLabel,
  classificationCompact,
  isExecuted,
  buildMappingSummary,
  type FieldClassification,
  type DeliveryMappingSummary,
} from '../src/lib/providers/delivery-classification';
import type { DirectorOverall, DirectorSegment } from '../src/lib/director/types';

// ---------------------------------------------------------------------------
// Classification model
// ---------------------------------------------------------------------------

describe('delivery classification model', () => {
  it('classifies SUPPORTED as executed', () => {
    expect(isExecuted('SUPPORTED')).toBe(true);
  });

  it('classifies MAPPED as executed', () => {
    expect(isExecuted('MAPPED')).toBe(true);
  });

  it('classifies SEMANTIC_ONLY as not executed', () => {
    expect(isExecuted('SEMANTIC_ONLY')).toBe(false);
  });

  it('classifies IGNORED as not executed', () => {
    expect(isExecuted('IGNORED')).toBe(false);
  });

  it('produces human-readable labels for each classification', () => {
    expect(classificationLabel('SUPPORTED')).toBe('Applied');
    expect(classificationLabel('MAPPED')).toBe('Mapped to engine control');
    expect(classificationLabel('SEMANTIC_ONLY')).toBe('Semantic guidance');
    expect(classificationLabel('IGNORED')).toBe('Not applied by this engine');
  });

  it('produces compact labels for space-constrained UI', () => {
    expect(classificationCompact('SUPPORTED')).toBe('Applied');
    expect(classificationCompact('MAPPED')).toBe('Mapped');
    expect(classificationCompact('SEMANTIC_ONLY')).toBe('Semantic');
    expect(classificationCompact('IGNORED')).toBe('Not applied');
  });
});

// ---------------------------------------------------------------------------
// Pocket classification
// ---------------------------------------------------------------------------

describe('Pocket Director mapping classification', () => {
  const pocketCaps = capabilitiesForEngine('pocket');

  it('classifies overall speed as IGNORED for Pocket', () => {
    expect(classifyOverallSpeed(pocketCaps)).toBe('IGNORED');
  });

  it('classifies overall exaggeration as IGNORED for Pocket', () => {
    expect(classifyOverallExaggeration(pocketCaps)).toBe('IGNORED');
  });

  it('classifies overall cfgWeight as IGNORED for Pocket', () => {
    expect(classifyOverallCfgWeight(pocketCaps)).toBe('IGNORED');
  });

  it('classifies overall style as SEMANTIC_ONLY', () => {
    expect(classifyOverallStyle()).toBe('SEMANTIC_ONLY');
  });

  it('classifies overall pace as SEMANTIC_ONLY', () => {
    expect(classifyOverallPace()).toBe('SEMANTIC_ONLY');
  });

  it('classifies overall energy as SEMANTIC_ONLY for Pocket', () => {
    expect(classifyOverallEnergy(pocketCaps)).toBe('SEMANTIC_ONLY');
  });

  it('classifies overall expressiveness as SEMANTIC_ONLY for Pocket', () => {
    expect(classifyOverallExpressiveness(pocketCaps)).toBe('SEMANTIC_ONLY');
  });

  it('classifies segment tone as SEMANTIC_ONLY', () => {
    expect(classifySegmentTone()).toBe('SEMANTIC_ONLY');
  });

  it('classifies segment speed as IGNORED for Pocket', () => {
    expect(classifySegmentSpeed(pocketCaps)).toBe('IGNORED');
  });

  it('classifies segment energy as SEMANTIC_ONLY for Pocket', () => {
    expect(classifySegmentEnergy(pocketCaps)).toBe('SEMANTIC_ONLY');
  });

  it('classifies segment emphasis as SEMANTIC_ONLY', () => {
    expect(classifySegmentEmphasis()).toBe('SEMANTIC_ONLY');
  });

  it('classifies segment pause as SEMANTIC_ONLY', () => {
    expect(classifySegmentPause()).toBe('SEMANTIC_ONLY');
  });

  it('classifies segment exaggeration as IGNORED for Pocket', () => {
    expect(classifySegmentExaggeration(pocketCaps)).toBe('IGNORED');
  });

  it('classifies segment cfgWeight as IGNORED for Pocket', () => {
    expect(classifySegmentCfgWeight(pocketCaps)).toBe('IGNORED');
  });

  it('classifies all overall fields for Pocket', () => {
    const cls = classifyOverallFields(pocketCaps);
    expect(cls.style).toBe('SEMANTIC_ONLY');
    expect(cls.pace).toBe('SEMANTIC_ONLY');
    expect(cls.energy).toBe('SEMANTIC_ONLY');
    expect(cls.expressiveness).toBe('SEMANTIC_ONLY');
    expect(cls.exaggeration).toBe('IGNORED');
    expect(cls.cfgWeight).toBe('IGNORED');
    expect(cls.speed).toBe('IGNORED');
  });

  it('classifies all segment fields for Pocket', () => {
    const cls = classifySegmentFields(pocketCaps);
    expect(cls.tone).toBe('SEMANTIC_ONLY');
    expect(cls.speed).toBe('IGNORED');
    expect(cls.energy).toBe('SEMANTIC_ONLY');
    expect(cls.emphasis).toBe('SEMANTIC_ONLY');
    expect(cls.pauseAfterMs).toBe('SEMANTIC_ONLY');
    expect(cls.exaggeration).toBe('IGNORED');
    expect(cls.cfgWeight).toBe('IGNORED');
  });
});

// ---------------------------------------------------------------------------
// Removed engines classify as fully unsupported (v1.2.0 Pocket-only)
// ---------------------------------------------------------------------------

describe('removed engines never classify controls as supported', () => {
  // Chatterbox and OBI were removed from the runtime; their ids fall back to
  // the conservative default capability set, so the UI can never present a
  // removed engine's controls as executable.
  for (const removedEngine of ['chatterbox', 'obi']) {
    it(`${removedEngine}: overall speed/controls classify as IGNORED`, () => {
      const caps = capabilitiesForEngine(removedEngine);
      expect(classifyOverallSpeed(caps)).toBe('IGNORED');
      expect(classifyOverallExaggeration(caps)).toBe('IGNORED');
      expect(classifyOverallCfgWeight(caps)).toBe('IGNORED');
    });

    it(`${removedEngine}: segment controls classify as IGNORED/SEMANTIC_ONLY`, () => {
      const cls = classifySegmentFields(capabilitiesForEngine(removedEngine));
      expect(cls.speed).toBe('IGNORED');
      expect(cls.exaggeration).toBe('IGNORED');
      expect(cls.cfgWeight).toBe('IGNORED');
      expect(cls.tone).toBe('SEMANTIC_ONLY');
    });
  }
});

// ---------------------------------------------------------------------------
// Engine switching does not mutate DeliveryPlan
// ---------------------------------------------------------------------------

describe('engine switching does not mutate DeliveryPlan', () => {
  const basePlan: DirectorOverall = {
    style: 'Professional',
    pace: 'Medium',
    energy: 'Medium',
    expressiveness: 'Natural',
    exaggeration: 0.5,
    cfgWeight: 0.5,
    speed: 1.0,
  };

  const baseSegment: DirectorSegment = {
    id: 1,
    text: 'Artificial intelligence can help cybersecurity professionals.',
    purpose: 'explanation',
    tone: 'serious',
    speed: 0.95,
    energy: 'Medium',
    emphasis: ['cybersecurity', 'professionals'],
    pauseAfterMs: 300,
    exaggeration: 0.35,
    cfgWeight: 0.5,
  };

  it('Pocket classification does not mutate the plan', () => {
    const pocketCaps = capabilitiesForEngine('pocket');
    const overallClass = classifyOverallFields(pocketCaps);
    const segmentClass = classifySegmentFields(pocketCaps);
    // Classification is read-only — the plan is untouched
    expect(basePlan.style).toBe('Professional');
    expect(basePlan.speed).toBe(1.0);
    expect(baseSegment.tone).toBe('serious');
    expect(baseSegment.speed).toBe(0.95);
    expect(typeof overallClass).toBe('object');
    expect(typeof segmentClass).toBe('object');
  });

  it('Unknown-engine classification does not mutate the plan', () => {
    const caps = capabilitiesForEngine('doesnotexist');
    const overallClass = classifyOverallFields(caps);
    const segmentClass = classifySegmentFields(caps);
    expect(basePlan.style).toBe('Professional');
    expect(basePlan.speed).toBe(1.0);
    expect(baseSegment.tone).toBe('serious');
    expect(baseSegment.speed).toBe(0.95);
  });

  it('Switching classification sources does not mutate DeliveryPlan values', () => {
    const plan = { ...basePlan, speed: 0.9 };
    const segment = { ...baseSegment, speed: 0.95 };
    const beforeSpeed = plan.speed;
    const beforeSegSpeed = segment.speed;
    const pocketCls = classifyOverallFields(capabilitiesForEngine('pocket'));
    const unknownCls = classifyOverallFields(capabilitiesForEngine('doesnotexist'));
    // Plans are identical — only classifications differ
    expect(plan.speed).toBe(beforeSpeed);
    expect(segment.speed).toBe(beforeSegSpeed);
    expect(pocketCls.speed).toBe('IGNORED');
    expect(unknownCls.speed).toBe('IGNORED');
  });

  it('Classification for removed engine ids does not mutate DeliveryPlan values', () => {
    const plan = { ...basePlan, exaggeration: 0.4, cfgWeight: 0.6 };
    const segment = { ...baseSegment, exaggeration: 0.35, cfgWeight: 0.5 };
    const beforeExagg = plan.exaggeration;
    const beforeCfg = plan.cfgWeight;
    const removedCls = classifyOverallFields(capabilitiesForEngine('chatterbox'));
    const pocketCls = classifyOverallFields(capabilitiesForEngine('pocket'));
    expect(plan.exaggeration).toBe(beforeExagg);
    expect(plan.cfgWeight).toBe(beforeCfg);
    expect(removedCls.exaggeration).toBe('IGNORED');
    expect(pocketCls.exaggeration).toBe('IGNORED');
  });
});

// ---------------------------------------------------------------------------
// Unknown engine falls back safely
// ---------------------------------------------------------------------------

describe('unknown engine falls back safely', () => {
  it('unknown engine gets conservative capabilities', () => {
    const caps = capabilitiesForEngine('doesnotexist');
    expect(caps.speedControl).toBe(false);
    expect(caps.exaggeration).toBe(false);
    expect(caps.cfgWeight).toBe(false);
    expect(caps.pitchShift).toBe(true);
  });

  it('unknown engine classifies speed as IGNORED', () => {
    const caps = capabilitiesForEngine('unknown');
    expect(classifyOverallSpeed(caps)).toBe('IGNORED');
    expect(classifySegmentSpeed(caps)).toBe('IGNORED');
  });

  it('unknown engine classifies exaggeration as IGNORED', () => {
    const caps = capabilitiesForEngine('unknown');
    expect(classifyOverallExaggeration(caps)).toBe('IGNORED');
    expect(classifySegmentExaggeration(caps)).toBe('IGNORED');
  });

  it('unknown engine classifies energy as SEMANTIC_ONLY', () => {
    const caps = capabilitiesForEngine('unknown');
    expect(classifyOverallEnergy(caps)).toBe('SEMANTIC_ONLY');
    expect(classifySegmentEnergy(caps)).toBe('SEMANTIC_ONLY');
  });

  it('null engine falls back safely', () => {
    const caps = capabilitiesForEngine(null);
    expect(classifyOverallSpeed(caps)).toBe('IGNORED');
  });

  it('undefined engine falls back safely', () => {
    const caps = capabilitiesForEngine(undefined);
    expect(classifySegmentSpeed(caps)).toBe('IGNORED');
  });
});

// ---------------------------------------------------------------------------
// buildMappingSummary
// ---------------------------------------------------------------------------

describe('buildMappingSummary', () => {
  const baseOverall: DirectorOverall = {
    style: 'Professional',
    pace: 'Medium',
    energy: 'Medium',
    expressiveness: 'Natural',
    exaggeration: 0.5,
    cfgWeight: 0.5,
    speed: 1.0,
  };

  const baseSegment: DirectorSegment = {
    id: 1,
    text: 'Test segment.',
    purpose: 'explanation',
    tone: 'serious',
    speed: 0.95,
    energy: 'Medium',
    emphasis: ['test'],
    pauseAfterMs: 300,
    exaggeration: 0.35,
    cfgWeight: 0.5,
  };

  it('Pocket summary shows semantic-only and ignored', () => {
    const summary = buildMappingSummary(baseOverall, baseSegment, capabilitiesForEngine('pocket'));
    // Pocket applies nothing from the segment-level fields; pitch is a post-processing step
    // not included in buildMappingSummary's segment field list
    expect(summary.applied).toEqual([]);
    expect(summary.mapped).toEqual([]);
    expect(summary.semantic).toContain('Style');
    expect(summary.semantic).toContain('Pace');
    expect(summary.semantic).toContain('Energy');
    expect(summary.semantic).toContain('Expressiveness');
    expect(summary.semantic).toContain('Tone');
    expect(summary.semantic).toContain('Emphasis');
    expect(summary.semantic).toContain('Pause');
    expect(summary.ignored).toContain('Speed');
    expect(summary.ignored).toContain('Exaggeration');
    expect(summary.ignored).toContain('CFG Weight');
  });

  it('Removed-engine summary shows nothing applied (conservative fallback)', () => {
    const summary = buildMappingSummary(baseOverall, baseSegment, capabilitiesForEngine('chatterbox'));
    expect(summary.applied).toEqual([]);
    expect(summary.ignored).toContain('Speed');
    expect(summary.ignored).toContain('Exaggeration');
    expect(summary.ignored).toContain('CFG Weight');
  });
});

// ---------------------------------------------------------------------------
// Provider mapping UI matches actual generation mapping
// ---------------------------------------------------------------------------

describe('classification matches actual backend mapping', () => {
  it('Pocket: UI says speed not applied, backend records it as ignored', () => {
    const caps = capabilitiesForEngine('pocket');
    const classification = classifySegmentSpeed(caps);
    const mapped = mapDeliveryToProvider({ speed: 0.9 }, 'pocket');
    // UI classification: IGNORED — the engine cannot execute speed control
    expect(classification).toBe('IGNORED');
    // Backend: unsupported control is neutralized (never leaks the requested
    // value to the adapter) and recorded as ignored.
    expect(mapped.speed).toBe(1);
    expect(mapped.ignored).toContain('speed');
  });

  it('Removed engine: UI says speed ignored, backend neutralizes it', () => {
    const caps = capabilitiesForEngine('chatterbox');
    const classification = classifySegmentSpeed(caps);
    const mapped = mapDeliveryToProvider({ speed: 0.9 }, 'chatterbox');
    expect(classification).toBe('IGNORED');
    expect(mapped.speed).toBe(1);
    expect(mapped.ignored).toContain('speed');
  });

  it('Pocket: UI says exaggeration not applied, backend records it as ignored', () => {
    const caps = capabilitiesForEngine('pocket');
    const classification = classifySegmentExaggeration(caps);
    const mapped = mapDeliveryToProvider({ exaggeration: 0.4 }, 'pocket');
    expect(classification).toBe('IGNORED');
    // Exaggeration is not in mapped output (no key), but is in ignored list
    expect('exaggeration' in mapped).toBe(false);
    expect(mapped.ignored).toContain('exaggeration');
  });

  it('Removed engine: UI says exaggeration ignored, backend drops it', () => {
    const caps = capabilitiesForEngine('chatterbox');
    const classification = classifySegmentExaggeration(caps);
    const mapped = mapDeliveryToProvider({ exaggeration: 0.4 }, 'chatterbox');
    expect(classification).toBe('IGNORED');
    expect('exaggeration' in mapped).toBe(false);
    expect(mapped.ignored).toContain('exaggeration');
  });

  it('Pocket: UI says cfgWeight not applied, backend records it as ignored', () => {
    const caps = capabilitiesForEngine('pocket');
    const classification = classifySegmentCfgWeight(caps);
    const mapped = mapDeliveryToProvider({ cfgWeight: 0.6 }, 'pocket');
    expect(classification).toBe('IGNORED');
    expect('cfgWeight' in mapped).toBe(false);
    expect(mapped.ignored).toContain('cfgWeight');
  });

  it('Removed engine: UI says cfgWeight ignored, backend drops it', () => {
    const caps = capabilitiesForEngine('chatterbox');
    const classification = classifySegmentCfgWeight(caps);
    const mapped = mapDeliveryToProvider({ cfgWeight: 0.6 }, 'chatterbox');
    expect(classification).toBe('IGNORED');
    expect('cfgWeight' in mapped).toBe(false);
    expect(mapped.ignored).toContain('cfgWeight');
  });

  it('Every engine id: tone is always SEMANTIC_ONLY (not a backend parameter)', () => {
    expect(classifySegmentTone()).toBe('SEMANTIC_ONLY');
    const mapped = mapDeliveryToProvider({}, 'pocket');
    expect(Object.keys(mapped)).not.toContain('tone');
  });

  it('Pocket: energy is SEMANTIC_ONLY, backend does not receive energy', () => {
    const caps = capabilitiesForEngine('pocket');
    expect(classifySegmentEnergy(caps)).toBe('SEMANTIC_ONLY');
    const mapped = mapDeliveryToProvider({}, 'pocket');
    expect(Object.keys(mapped)).not.toContain('energy');
  });

  it('Removed engine: energy falls back to SEMANTIC_ONLY, backend receives nothing', () => {
    const caps = capabilitiesForEngine('chatterbox');
    expect(classifySegmentEnergy(caps)).toBe('SEMANTIC_ONLY');
    const mapped = mapDeliveryToProvider({ exaggeration: 0.5 }, 'chatterbox');
    expect('exaggeration' in mapped).toBe(false);
  });
});
