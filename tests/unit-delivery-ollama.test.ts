import { describe, expect, it } from 'vitest';
import { validateOllamaOutput } from '@/lib/ollama-validate';

describe('validateOllamaOutput (LLM resolver output gate)', () => {
  it('accepts a clean settings object', () => {
    const res = validateOllamaOutput({ style: 'professional', speed: 0.92, pause_profile: 'natural' });
    expect(res).not.toBeNull();
    expect(res!.style).toBe('professional');
    expect(res!.speed).toBeCloseTo(0.92, 2);
    expect(res!.pauseProfile).toBe('natural');
  });

  it('normalizes verbose values from real models', () => {
    // gemma4:12b produced exactly these verbose values in live testing.
    const res = validateOllamaOutput({ style: 'professional instructor', speed: 0.92, pause_profile: 'natural pauses' });
    expect(res).not.toBeNull();
    expect(res!.style).toBe('professional');
    expect(res!.pauseProfile).toBe('natural');
  });

  it('rejects unknown keys (the model must not invent settings)', () => {
    expect(validateOllamaOutput({ style: 'professional', emotion: 'happy' })).toBeNull();
    expect(validateOllamaOutput({ emphasis: true })).toBeNull();
  });

  it('rejects unknown values', () => {
    expect(validateOllamaOutput({ style: 'screaming' })).toBeNull();
    expect(validateOllamaOutput({ pause_profile: 'everywhere' })).toBeNull();
    expect(validateOllamaOutput({ speed: 99 })).toBeNull();
    expect(validateOllamaOutput({ pitch_semitones: 1.5 })).toBeNull();
    expect(validateOllamaOutput({ cfg_strength: 'high' })).toBeNull();
  });

  it('rejects an empty result (nothing mapped)', () => {
    expect(validateOllamaOutput({})).toBeNull();
  });

  it('accepts numeric pitch shifts within range', () => {
    const res = validateOllamaOutput({ pitch_semitones: -2 });
    expect(res).not.toBeNull();
    expect(res!.pitchSemitones).toBe(-2);
  });
});
