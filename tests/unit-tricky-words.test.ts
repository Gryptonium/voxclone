import { describe, expect, it } from 'vitest';
import { findTrickyWords } from '@/lib/tricky-words';

describe('findTrickyWords', () => {
  it('flags all-caps acronyms (3+ chars)', () => {
    const words = findTrickyWords('The NASA HTTP TTS server crashed.');
    expect(words).toContainEqual({ word: 'NASA', kind: 'acronym' });
    expect(words).toContainEqual({ word: 'HTTP', kind: 'acronym' });
    expect(words).toContainEqual({ word: 'TTS', kind: 'acronym' });
  });

  it('flags caps+digit tokens like "G7-VPN"', () => {
    expect(findTrickyWords('Built for G7-VPN')).toContainEqual({ word: 'G7-VPN', kind: 'acronym' });
  });

  it('flags mixed-case brand words', () => {
    expect(findTrickyWords('My iPhone and VoxClone WiFi')).toContainEqual({ word: 'iPhone', kind: 'mixed-case' });
    expect(findTrickyWords('My iPhone and VoxClone WiFi')).toContainEqual({ word: 'VoxClone', kind: 'mixed-case' });
    expect(findTrickyWords('My iPhone and VoxClone WiFi')).toContainEqual({ word: 'WiFi', kind: 'mixed-case' });
  });

  it('flags diacritics and non-Latin scripts as non-english', () => {
    expect(findTrickyWords('a crème brûlée')).toContainEqual({ word: 'crème', kind: 'non-english' });
    expect(findTrickyWords('über cool')).toContainEqual({ word: 'über', kind: 'non-english' });
    expect(findTrickyWords('你好世界')).toContainEqual({ word: '你好世界', kind: 'non-english' });
    expect(findTrickyWords('Привет мир')).toContainEqual({ word: 'Привет', kind: 'non-english' });
  });

  it('leaves plain English untouched', () => {
    expect(findTrickyWords('The quick brown fox jumps over the lazy dog.')).toEqual([]);
    expect(findTrickyWords('Hello World from the Studio')).toEqual([]);
  });

  it('ignores short all-caps like I, OK, AI', () => {
    expect(findTrickyWords('I said OK to AI today')).toEqual([]);
  });

  it('deduplicates repeated words and ignores punctuation', () => {
    const words = findTrickyWords('NASA! NASA, HTTP. NASA');
    expect(words).toEqual([
      { word: 'NASA', kind: 'acronym' },
      { word: 'HTTP', kind: 'acronym' },
    ]);
  });
});
