import { describe, expect, it } from 'vitest';
import {
  DELIVERY_STYLES,
  mentionsPronunciation,
  resolveDeliveryInstructions,
  type ResolvedDelivery,
} from '@/lib/delivery';

describe('resolveDeliveryInstructions (keyword resolver)', () => {
  it('returns an empty result for blank input', () => {
    expect(resolveDeliveryInstructions('')).toEqual({ matched: [], unmatched: [], source: 'keyword' });
    expect(resolveDeliveryInstructions('   ')).toEqual({ matched: [], unmatched: [], source: 'keyword' });
  });

  it('maps style keywords to style references', () => {
    expect(resolveDeliveryInstructions('Speak professionally').style).toBe('professional');
    expect(resolveDeliveryInstructions('Use a calm tone').style).toBe('calm');
    expect(resolveDeliveryInstructions('Energetic presentation style').style).toBe('energetic');
    expect(resolveDeliveryInstructions('Educational course delivery').style).toBe('educational');
    expect(resolveDeliveryInstructions('Documentary narration').style).toBe('documentary');
    expect(resolveDeliveryInstructions('Conversational and friendly').style).toBe('conversational');
    expect(resolveDeliveryInstructions('Authoritative and direct').style).toBe('authoritative');
  });

  it('maps instructor/narrator phrasings to styles', () => {
    expect(resolveDeliveryInstructions('Use a professional cybersecurity instructor tone').style).toBe('professional');
    expect(resolveDeliveryInstructions('Narrate like a documentary').style).toBe('documentary');
  });

  it('maps pace words to native speed values', () => {
    const cases: Array<[string, number]> = [
      ['speak very slowly', 0.7],
      ['slowly', 0.85],
      ['slightly slow pace', 0.92],
      ['normal pace', 1.0],
      ['slightly fast', 1.08],
      ['fast and direct', 1.2],
    ];
    for (const [input, expected] of cases) {
      expect(resolveDeliveryInstructions(input).speed, input).toBe(expected);
    }
  });

  it('maps guidance-strength words to cfg_strength', () => {
    expect(resolveDeliveryInstructions('follow the reference closely').cfgStrength).toBe(4.0);
    expect(resolveDeliveryInstructions('strong style fidelity').cfgStrength).toBe(3.5);
    expect(resolveDeliveryInstructions('subtle guidance').cfgStrength).toBe(1.5);
  });

  it('maps reference-preservation phrasing to high guidance', () => {
    expect(resolveDeliveryInstructions('preserving the characteristics of the reference voice').cfgStrength).toBe(4.0);
    expect(resolveDeliveryInstructions("Keep the original speaker's vocal identity").cfgStrength).toBe(4.0);
    expect(resolveDeliveryInstructions("keep the speaker's voice characteristics").cfgStrength).toBe(4.0);
  });

  it('maps deliberate-care phrasings to a gentle slowdown', () => {
    expect(resolveDeliveryInstructions('pronounce every word without rushing').speed).toBe(0.95);
    expect(resolveDeliveryInstructions('prioritize accurate pronunciation over speaking speed').speed).toBe(0.95);
    // An explicit slow still wins over the care phrasing.
    expect(resolveDeliveryInstructions('speak slightly slow without rushing').speed).toBe(0.92);
    // A bare "normally" (acronym context) must not reset the slowdown.
    expect(resolveDeliveryInstructions('slowly unless the acronym is normally spoken as a word').speed).toBe(0.85);
  });

  it('reports pronunciation guidance as unsupported', () => {
    const res = resolveDeliveryInstructions('pronounce acronyms letter by letter with clear articulation');
    expect(res.unmatched.some((u) => u.includes('pronunciation'))).toBe(true);
  });

  it('mentionsPronunciation flags pronunciation/acronym phrasing', () => {
    expect(mentionsPronunciation('pronounce every word carefully')).toBe(true);
    expect(mentionsPronunciation('spell acronyms out letter by letter')).toBe(true);
    expect(mentionsPronunciation('use clear syllable articulation')).toBe(true);
    expect(mentionsPronunciation('calm and slightly slow')).toBe(false);
  });

  it('maps pause phrasings to pause profiles', () => {
    expect(resolveDeliveryInstructions('add natural pauses between concepts').pauseProfile).toBe('natural');
    expect(resolveDeliveryInstructions('long pauses').pauseProfile).toBe('long');
    expect(resolveDeliveryInstructions('short pauses').pauseProfile).toBe('short');
    expect(resolveDeliveryInstructions('no pauses, tight delivery').pauseProfile).toBe('none');
  });

  it('maps pitch words to semitone post-processing', () => {
    expect(resolveDeliveryInstructions('a deeper voice').pitchSemitones).toBe(-2);
    expect(resolveDeliveryInstructions('speak with a brighter tone').pitchSemitones).toBe(2);
  });

  it('reports unsupported requests honestly in unmatched', () => {
    const res = resolveDeliveryInstructions('Emphasize the key terms and sound excited');
    expect(res.unmatched.some((u) => u.includes('emphasis'))).toBe(true);
    expect(res.unmatched.some((u) => u.includes('emotion'))).toBe(true);
  });

  it('combines multiple controls from one sentence', () => {
    const res: ResolvedDelivery = resolveDeliveryInstructions(
      'Calm and confident professional instructor, slightly slow, with natural pauses.'
    );
    expect(res.style).toBe('calm'); // first style keyword in text order
    expect(res.speed).toBe(0.92);
    expect(res.pauseProfile).toBe('natural');
    expect(res.matched.length).toBeGreaterThanOrEqual(3);
  });

  it('every style keyword maps to a known style', () => {
    for (const s of DELIVERY_STYLES) {
      const res = resolveDeliveryInstructions(`use the ${s} style`);
      expect(res.style).toBe(s);
    }
  });
});
