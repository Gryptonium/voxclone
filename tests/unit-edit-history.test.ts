import { describe, expect, it } from 'vitest';
import { capHistory, HISTORY_MAX_ENTRIES, type HistoryEntry } from '@/lib/edit-history';
import type { AudioClip } from '@/lib/audio-editing';

function entry(samples: number, label: string): HistoryEntry {
  const clip: AudioClip = { sampleRate: 1000, length: samples, channels: [new Float32Array(samples)] };
  return { clip, label };
}

describe('edit history (capHistory)', () => {
  it('leaves a small history untouched', () => {
    const history = [entry(10, 'Original audio'), entry(10, 'Trim to selection'), entry(10, 'Normalize')];
    const { history: capped, cursor } = capHistory(history, 2);
    expect(capped).toBe(history);
    expect(cursor).toBe(2);
  });

  it('trims the oldest entries when the entry count cap is exceeded and adjusts the cursor', () => {
    const history = Array.from({ length: HISTORY_MAX_ENTRIES + 5 }, (_, i) => entry(10, `Step ${i}`));
    const { history: capped, cursor } = capHistory(history, history.length - 1);
    expect(capped).toHaveLength(HISTORY_MAX_ENTRIES);
    expect(capped[0]!.label).toBe(`Step ${5}`); // oldest 5 dropped
    expect(cursor).toBe(HISTORY_MAX_ENTRIES - 1); // still points at the last state
  });

  it('clamps the cursor to 0 when the current state would be trimmed away', () => {
    const history = Array.from({ length: HISTORY_MAX_ENTRIES + 5 }, (_, i) => entry(10, `Step ${i}`));
    const { cursor } = capHistory(history, 2);
    expect(cursor).toBe(0);
  });

  it('trims by total samples even when the entry count is low', () => {
    // 3 entries of 20M samples each = 60M > 40M budget -> drop the oldest one.
    const history = [entry(20_000_000, 'A'), entry(20_000_000, 'B'), entry(20_000_000, 'C')];
    const { history: capped, cursor } = capHistory(history, 2);
    expect(capped.map((e) => e.label)).toEqual(['B', 'C']);
    expect(cursor).toBe(1);
  });
});
