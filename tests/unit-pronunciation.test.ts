import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRONUNCIATION_OVERRIDES,
  applyPronunciationOverrides,
} from '@/lib/pronunciation';

describe('applyPronunciationOverrides', () => {
  it('maps technical terms to pronunciation-friendly spellings', () => {
    expect(applyPronunciationOverrides('NVIDIA released a new GPU.', DEFAULT_PRONUNCIATION_OVERRIDES)).toBe(
      'en-vee-dee-uh released a new GPU.'
    );
    expect(applyPronunciationOverrides('Call me ASAP.', DEFAULT_PRONUNCIATION_OVERRIDES)).toBe(
      'Call me ay ess ay pee.'
    );
  });

  it('replaces whole words only — never substrings', () => {
    const out = applyPronunciationOverrides('Ethernet and ethernets differ.', DEFAULT_PRONUNCIATION_OVERRIDES);
    expect(out).toContain('ee-ther-net and ethernets differ.');
  });

  it('expands dotted abbreviations even against punctuation', () => {
    expect(applyPronunciationOverrides('Use simple tools, e.g., a hammer.', DEFAULT_PRONUNCIATION_OVERRIDES)).toBe(
      'Use simple tools, for example, a hammer.'
    );
    // The abbreviation's own dot is consumed by the expansion ("etc." →
    // "et cetera"); surrounding commas/sentence punctuation are preserved.
    expect(applyPronunciationOverrides('Dr. Smith, etc.', DEFAULT_PRONUNCIATION_OVERRIDES)).toBe(
      'Doctor Smith, et cetera'
    );
  });

  it('expands month and weekday abbreviations to full names', () => {
    expect(applyPronunciationOverrides('On Jan. 15, Dr. Jones returns.', DEFAULT_PRONUNCIATION_OVERRIDES)).toBe(
      'On January 15, Doctor Jones returns.'
    );
  });

  it('expands U.S./U.S.A. without clobbering each other', () => {
    expect(applyPronunciationOverrides('The U.S. Navy and U.S.A. flag.', DEFAULT_PRONUNCIATION_OVERRIDES)).toBe(
      'The United States Navy and United States of America flag.'
    );
  });

  it('is case-insensitive', () => {
    expect(applyPronunciationOverrides('E.G. and I.E.', DEFAULT_PRONUNCIATION_OVERRIDES)).toBe(
      'for example and that is'
    );
  });

  it('does not touch ambiguous dotted tokens (No., est.)', () => {
    const out = applyPronunciationOverrides('No. I disagree. Est. 1994.', DEFAULT_PRONUNCIATION_OVERRIDES);
    expect(out).toBe('No. I disagree. Est. 1994.');
  });

  it('returns the input unchanged when nothing matches', () => {
    const text = 'Plain text with nothing to fix.';
    expect(applyPronunciationOverrides(text, DEFAULT_PRONUNCIATION_OVERRIDES)).toBe(text);
    expect(applyPronunciationOverrides(text, {})).toBe(text);
  });

  it('honors custom dictionary entries that override defaults', () => {
    const custom = { ...DEFAULT_PRONUNCIATION_OVERRIDES, nvidia: 'nuh-vid-ee-uh' };
    expect(applyPronunciationOverrides('NVIDIA is here.', custom)).toBe('nuh-vid-ee-uh is here.');
  });
});
