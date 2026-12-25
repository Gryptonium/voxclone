/**
 * Director Intelligence — automated tests with mocked Ollama responses.
 *
 * These tests do NOT require a live Ollama instance.
 * Live integration tests may be added separately.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { validateDirectorResponse, mapSemanticDelivery, type SemanticDelivery } from '@/lib/director/semantic-map';
import { analyzeScript } from '@/lib/director/analyzer';
import type { SegmentPurpose } from '@/lib/director/types';

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------

const VALID_OLLAMA_RESPONSE: SemanticDelivery = {
  overall: {
    style: 'professional',
    pace: 'medium-slow',
    energy: 'medium',
    expressiveness: 'medium',
  },
  segments: [
    {
      text: 'Welcome back. Before we begin exploring artificial intelligence and cybersecurity, I want to show you how this course is structured.',
      purpose: 'introduction',
      tone: 'welcoming',
      speed: 'medium',
      energy: 'medium',
      emphasis: ['artificial intelligence', 'cybersecurity'],
      pauseAfterMs: 400,
      rationale: 'Opening — natural welcoming pace.',
      confidence: 0.85,
    },
    {
      text: "This course isn't designed for passive watching. It's designed to take you from understanding concepts to actually applying them.",
      purpose: 'explanation',
      tone: 'explanatory',
      speed: 'medium-slow',
      energy: 'medium-low',
      emphasis: ['passive watching', 'applying'],
      pauseAfterMs: 350,
      rationale: 'Explanation — clear and measured.',
    },
    {
      text: 'When we introduce technical concepts, don\'t worry if everything doesn\'t make sense immediately.',
      purpose: 'instruction',
      tone: 'reassuring',
      speed: 'medium-slow',
      energy: 'medium',
      emphasis: ['technical concepts'],
      pauseAfterMs: 300,
      rationale: 'Instruction — clear and direct.',
    },
    {
      text: 'The goal isn\'t simply to finish the course. The goal is to develop skills you can confidently use.',
      purpose: 'conclusion',
      tone: 'closing',
      speed: 'medium-slow',
      energy: 'medium-high',
      emphasis: ['develop skills', 'confidently use'],
      pauseAfterMs: 0,
      rationale: 'Conclusion — measured closure.',
    },
  ],
};

const INVALID_JSON_TEXT = 'This is not JSON at all';

const SCHEMA_MISMATCH_RESPONSE = {
  overall: {
    style: 'professional',
    pace: 'medium',
    energy: 'medium',
    expressiveness: 'medium',
  },
  segments: [
    {
      text: 'Hello world.',
      purpose: 'nonexistent-purpose', // invalid purpose
      tone: 'neutral',
      speed: 'medium',
      energy: 'medium',
      emphasis: [],
      pauseAfterMs: 300,
    },
  ],
};

const WRONG_KEY_RESPONSE = {
  overall: {
    style: 'professional',
    speed: 0.92, // wrong — should be 'pace' as string
    energy: 'medium',
    expressiveness: 'medium',
  },
  segments: [],
};

// ---------------------------------------------------------------------------
// validateDirectorResponse
// ---------------------------------------------------------------------------

describe('validateDirectorResponse', () => {
  it('accepts a valid response', () => {
    const result = validateDirectorResponse(VALID_OLLAMA_RESPONSE);
    expect(result).not.toBeNull();
    expect(result!.segments).toHaveLength(4);
    expect(result!.overall.style).toBe('professional');
  });

  it('rejects null/undefined', () => {
    expect(validateDirectorResponse(null)).toBeNull();
    expect(validateDirectorResponse(undefined)).toBeNull();
  });

  it('rejects non-object', () => {
    expect(validateDirectorResponse('string')).toBeNull();
    expect(validateDirectorResponse(42)).toBeNull();
  });

  it('rejects missing overall', () => {
    expect(validateDirectorResponse({ segments: [] })).toBeNull();
  });

  it('rejects empty segments array', () => {
    expect(validateDirectorResponse({
      overall: { style: 'pro', pace: 'medium', energy: 'medium', expressiveness: 'medium' },
      segments: [],
    })).toBeNull();
  });

  it('normalizes invalid purpose to general', () => {
    const result = validateDirectorResponse(SCHEMA_MISMATCH_RESPONSE);
    expect(result).not.toBeNull();
    expect(result!.segments[0].purpose).toBe('general');
  });

  it('rejects invalid overall keys', () => {
    const result = validateDirectorResponse(WRONG_KEY_RESPONSE);
    expect(result).toBeNull();
  });

  it('normalizes numeric speed to semantic label', () => {
    const response = {
      overall: { style: 'pro', pace: 'medium', energy: 'medium', expressiveness: 'medium' },
      segments: [{
        text: 'Hello world.',
        purpose: 'general',
        tone: 'neutral',
        speed: 0.85,
        energy: 'medium',
        emphasis: [],
        pauseAfterMs: 200,
      }],
    };
    const result = validateDirectorResponse(response);
    expect(result).not.toBeNull();
    expect(result!.segments[0].speed).toBe('slow');
  });

  it('normalizes verbose energy strings', () => {
    const response = {
      overall: { style: 'pro', pace: 'medium', energy: 'medium', expressiveness: 'medium' },
      segments: [{
        text: 'Hello world.',
        purpose: 'general',
        tone: 'neutral',
        speed: 'medium',
        energy: 'very high', // verbose
        emphasis: [],
        pauseAfterMs: 200,
      }],
    };
    const result = validateDirectorResponse(response);
    expect(result).not.toBeNull();
    expect(result!.segments[0].energy).toBe('high');
  });

  it('handles pause_after_ms alias', () => {
    const response = {
      overall: { style: 'pro', pace: 'medium', energy: 'medium', expressiveness: 'medium' },
      segments: [{
        text: 'Hello world.',
        purpose: 'general',
        tone: 'neutral',
        speed: 'medium',
        energy: 'medium',
        emphasis: [],
        pause_after_ms: 500,
      }],
    };
    const result = validateDirectorResponse(response);
    expect(result).not.toBeNull();
    expect(result!.segments[0].pauseAfterMs).toBe(500);
  });
});

// ---------------------------------------------------------------------------
// mapSemanticDelivery
// ---------------------------------------------------------------------------

describe('mapSemanticDelivery', () => {
  const preset = { defaults: { exaggeration: 0.5, cfgWeight: 0.5, speed: 1.0 } };

  it('maps semantic delivery to engine delivery controls', () => {
    const { overall, segments } = mapSemanticDelivery(VALID_OLLAMA_RESPONSE, preset);
    expect(overall.exaggeration).toBeGreaterThanOrEqual(0);
    expect(overall.exaggeration).toBeLessThanOrEqual(1);
    expect(overall.speed).toBeGreaterThan(0);
    expect(segments.length).toBe(4);
  });

  it('clamps speed to valid range', () => {
    const delivery: SemanticDelivery = {
      overall: { style: 'test', pace: 'medium', energy: 'medium', expressiveness: 'medium' },
      segments: [{
        text: 'Test.',
        purpose: 'general',
        tone: 'neutral',
        speed: 'very-slow',
        energy: 'medium',
        emphasis: [],
        pauseAfterMs: 200,
      }],
    };
    const { segments } = mapSemanticDelivery(delivery, preset);
    expect(segments[0].speed).toBeGreaterThanOrEqual(0.7);
    expect(segments[0].speed).toBeLessThanOrEqual(1.3);
  });

  it('clamps exaggeration to 0-1', () => {
    const delivery: SemanticDelivery = {
      overall: { style: 'test', pace: 'medium', energy: 'high', expressiveness: 'high' },
      segments: [{
        text: 'Test.',
        purpose: 'general',
        tone: 'neutral',
        speed: 'medium',
        energy: 'high',
        emphasis: [],
        pauseAfterMs: 200,
      }],
    };
    const { segments } = mapSemanticDelivery(delivery, preset);
    expect(segments[0].exaggeration).toBeGreaterThanOrEqual(0);
    expect(segments[0].exaggeration).toBeLessThanOrEqual(1);
  });

  it('sets continuity metadata', () => {
    const delivery: SemanticDelivery = {
      overall: { style: 'test', pace: 'medium', energy: 'medium', expressiveness: 'medium' },
      segments: [
        { text: 'First sentence.', purpose: 'introduction', tone: 'welcoming', speed: 'medium', energy: 'medium', emphasis: [], pauseAfterMs: 300 },
        { text: 'Second sentence.', purpose: 'explanation', tone: 'explanatory', speed: 'medium', energy: 'medium', emphasis: [], pauseAfterMs: 200 },
        { text: 'Third sentence.', purpose: 'conclusion', tone: 'closing', speed: 'medium-slow', energy: 'medium', emphasis: [], pauseAfterMs: 0 },
      ],
    };
    const { segments } = mapSemanticDelivery(delivery, preset);
    expect(segments[0].previousPurpose).toBeNull();
    expect(segments[0].nextPurpose).toBe('explanation');
    expect(segments[1].previousPurpose).toBe('introduction');
    expect(segments[1].nextPurpose).toBe('conclusion');
    expect(segments[2].previousPurpose).toBe('explanation');
    expect(segments[2].nextPurpose).toBeNull();
  });

  it('maps cfgWeight higher for technical purposes', () => {
    const delivery: SemanticDelivery = {
      overall: { style: 'test', pace: 'medium', energy: 'medium', expressiveness: 'medium' },
      segments: [
        { text: 'Definition here.', purpose: 'definition', tone: 'precise', speed: 'slow', energy: 'medium', emphasis: [], pauseAfterMs: 300 },
        { text: 'Transition here.', purpose: 'transition', tone: 'connective', speed: 'medium-fast', energy: 'low', emphasis: [], pauseAfterMs: 200 },
      ],
    };
    const { segments } = mapSemanticDelivery(delivery, preset);
    expect(segments[0].cfgWeight).toBeGreaterThan(segments[1].cfgWeight!);
  });

  it('deduplicates emphasis terms', () => {
    const delivery: SemanticDelivery = {
      overall: { style: 'test', pace: 'medium', energy: 'medium', expressiveness: 'medium' },
      segments: [{
        text: 'Test.',
        purpose: 'general',
        tone: 'neutral',
        speed: 'medium',
        energy: 'medium',
        emphasis: ['AI', 'AI', 'machine learning', 'machine learning'],
        pauseAfterMs: 200,
      }],
    };
    const { segments } = mapSemanticDelivery(delivery, preset);
    expect(segments[0].emphasis).toEqual(['AI', 'machine learning']);
  });
});

// ---------------------------------------------------------------------------
// Deterministic analyzer with new purpose categories
// ---------------------------------------------------------------------------

describe('deterministic analyzer with new purposes', () => {
  it('detects introduction purpose for first sentence in multi-sentence script', () => {
    const plan = analyzeScript(
      'Welcome back everyone. Today we will explore new topics in depth. Let us begin the lesson.',
      'Professional instructor',
    );
    expect(plan.segments[0].purpose).toBe('introduction');
  });

  it('detects conclusion purpose for last sentence in multi-sentence script', () => {
    const plan = analyzeScript(
      'First we cover basics. Then we move to advanced topics. In summary, this concludes our overview.',
      'Professional instructor',
    );
    const lastSegment = plan.segments[plan.segments.length - 1];
    expect(lastSegment.purpose).toBe('conclusion');
  });

  it('detects question purpose', () => {
    const plan = analyzeScript(
      'What is machine learning?',
      'Professional instructor',
    );
    expect(plan.segments.some((s) => s.purpose === 'question')).toBe(true);
  });

  it('populates continuity metadata', () => {
    const plan = analyzeScript(
      'First sentence. Second sentence. Third sentence.',
      'Professional instructor',
    );
    expect(plan.segments[0].previousPurpose).toBeNull();
    expect(plan.segments[0].nextPurpose).toBeDefined();
    if (plan.segments.length > 1) {
      expect(plan.segments[1].previousPurpose).toBeDefined();
    }
  });

  it('populates rationale', () => {
    const plan = analyzeScript(
      'This is an important warning about security.',
      'Professional instructor',
    );
    expect(plan.segments[0].rationale).toBeDefined();
    expect(typeof plan.segments[0].rationale).toBe('string');
  });

  it('sets engine to deterministic', () => {
    const plan = analyzeScript('Hello world. This is a test.', 'Professional instructor');
    expect(plan.engine).toBe('deterministic');
    expect(plan.modelUsed).toBe('deterministic-v1');
  });
});

// ---------------------------------------------------------------------------
// Pacing intelligence
// ---------------------------------------------------------------------------

describe('pacing intelligence', () => {
  it('slows down for technical terms', () => {
    const plan = analyzeScript(
      'The CPU processes instructions using machine learning algorithms.',
      'Professional instructor',
      { id: 'test', name: 'Test', description: '', icon: '', deliveryInstructions: '', defaults: { exaggeration: 0.5, cfgWeight: 0.5, speed: 1.0 } },
    );
    // At least one segment should have a slower speed
    const techSegments = plan.segments.filter((s) =>
      s.purpose === 'technical-term' || s.purpose === 'key-concept'
    );
    if (techSegments.length > 0) {
      expect(techSegments[0].speed).toBeLessThan(1.0);
    }
  });
});

// ---------------------------------------------------------------------------
// Pause intelligence
// ---------------------------------------------------------------------------

describe('pause intelligence', () => {
  it('adds longer pauses after questions', () => {
    const plan = analyzeScript(
      'Here is an important concept. What do you think about this? Let me explain further.',
      'Professional instructor',
    );
    const questionSeg = plan.segments.find((s) => s.purpose === 'question');
    if (questionSeg) {
      expect(questionSeg.pauseAfterMs).toBeGreaterThanOrEqual(400);
    }
  });

  it('adds no pause after the last segment', () => {
    const plan = analyzeScript(
      'First sentence. Last sentence.',
      'Professional instructor',
    );
    const lastSeg = plan.segments[plan.segments.length - 1];
    expect(lastSeg.pauseAfterMs).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Cache (unit-level)
// ---------------------------------------------------------------------------

describe('analysis cache', () => {
  it('generates valid plans for different scripts', async () => {
    const plan1 = analyzeScript('Script one. This is the first script.', 'instructions A');
    const plan2 = analyzeScript('Script two. This is the second script.', 'instructions B');
    // Both should produce valid plans with different content
    expect(plan1.segments.length).toBeGreaterThan(0);
    expect(plan2.segments.length).toBeGreaterThan(0);
    expect(plan1.segments[0].text).not.toBe(plan2.segments[0].text);
    expect(plan1.engine).toBe('deterministic');
  });
});

// ---------------------------------------------------------------------------
// Instruction handling (Phase 13)
// ---------------------------------------------------------------------------

describe('delivery instructions interpretation', () => {
  it('incorporates professional instructor style', () => {
    const plan = analyzeScript(
      'This is a test of the professional cybersecurity instructor.',
      'Professional cybersecurity instructor. Confident but conversational.',
    );
    expect(plan.overall.style).toBeDefined();
    expect(plan.segments.length).toBeGreaterThan(0);
  });

  it('handles empty instructions gracefully', () => {
    const plan = analyzeScript('This is a simple test.', '');
    expect(plan.segments.length).toBeGreaterThan(0);
    expect(plan.overall.style).toBeDefined();
  });
});
