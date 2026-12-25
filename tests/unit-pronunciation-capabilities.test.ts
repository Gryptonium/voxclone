import { describe, expect, it } from 'vitest';
import { getPronunciationCapabilities, toTtsPronunciation, type PronunciationCapabilities } from '@/lib/pronunciation-capabilities';

const ipaCaps: PronunciationCapabilities = { mode: 'ipa', supportsSsml: false, supportsPhoneticInput: true, label: 'ipa' };
const ssmlCaps: PronunciationCapabilities = { mode: 'ssml', supportsSsml: true, supportsPhoneticInput: false, label: 'ssml' };
const approxCaps = getPronunciationCapabilities('mock');

describe('getPronunciationCapabilities', () => {
  it('current text-only and historical legacy ids resolve to approximation', () => {
    for (const id of ['f5tts', 'mock']) { // f5tts = historical legacy id, must stay safe
      const caps = getPronunciationCapabilities(id);
      expect(caps.mode).toBe('approximation');
      expect(caps.supportsSsml).toBe(false);
      expect(caps.supportsPhoneticInput).toBe(false);
    }
  });

  it('unknown providers default to the safe approximation mode', () => {
    expect(getPronunciationCapabilities('some-future-model').mode).toBe('approximation');
    expect(getPronunciationCapabilities('').mode).toBe('approximation');
  });
});

describe('toTtsPronunciation', () => {
  const entry = { ipa: '/rɛd/', ttsText: 'red' };

  it('never sends raw IPA to a text-only model', () => {
    const out = toTtsPronunciation(entry, approxCaps);
    expect(out).toBe('red');
    expect(out).not.toContain('/');
  });

  it('emits IPA directly for phonetic-capable models', () => {
    expect(toTtsPronunciation(entry, ipaCaps)).toBe('/rɛd/');
  });

  it('emits valid SSML phoneme tags for SSML-capable models', () => {
    const out = toTtsPronunciation(entry, ssmlCaps)!;
    expect(out).toContain('<phoneme');
    expect(out).toContain('alphabet="ipa"');
    expect(out).toContain('ph="rɛd"');
    expect(out).toContain('>red</phoneme>');
  });

  it('falls back to the TTS text when no IPA is available', () => {
    expect(toTtsPronunciation({ ttsText: 'red' }, ipaCaps)).toBe('red');
    expect(toTtsPronunciation({ ttsText: 'red' }, ssmlCaps)).toBe('red');
  });
});
