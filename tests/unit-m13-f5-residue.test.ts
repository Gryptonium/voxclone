/**
 * M13 F5-TTS residue cleanup — active-runtime negative tests.
 *
 * Proves the removed legacy F5-TTS engine cannot re-enter the active runtime
 * through any supported surface: provider registry, engine advertisement,
 * generation validation, or the delivery resolver contract.
 */

import { describe, expect, it } from 'vitest';
import { getProviderForEngine, listAvailableEngines } from '@/lib/providers';
import { generateSchema } from '@/lib/validation';
import { TTS_ENGINES } from '@/lib/delivery';

describe('M13: F5 cannot become an active engine', () => {
  it('provider registry rejects an f5tts engine id', () => {
    expect(() => getProviderForEngine('f5tts')).toThrow(/Unknown TTS engine/);
  });

  it('engine advertisement never exposes f5tts (or any removed engine)', () => {
    const ids = listAvailableEngines().map((e) => e.id);
    expect(ids).not.toContain('f5tts');
    // The sole advertised engine is Pocket (v1.2.0 consolidation).
    expect(ids).toEqual(['pocket']);
  });

  it('generation validation rejects engine=f5tts', () => {
    const base = {
      voiceProfileId: '3b9f5e6a-8f4b-4b1a-9e2c-7a3f6d1c5b2a',
      text: 'Legacy engine must not be selectable.',
    };
    expect(generateSchema.safeParse({ ...base, engine: 'f5tts' }).success).toBe(false);
    // Pocket still parses.
    expect(generateSchema.safeParse({ ...base, engine: 'pocket' }).success).toBe(true);
  });

  it('delivery engine registry contains no f5tts', () => {
    expect(TTS_ENGINES).not.toContain('f5tts');
  });
});
