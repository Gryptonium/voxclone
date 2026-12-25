import type { AudioClip } from './audio-editing';

/**
 * One step in the audio editor's linear edit history: a clip snapshot plus a
 * human-readable label for the operation that produced it.
 */
export interface HistoryEntry {
  clip: AudioClip;
  /** e.g. "Delete selection", "Tempo 1.5×", "Fade in 0:01.2–0:04.5". */
  label: string;
}

/** Hard cap on the number of retained history states. */
export const HISTORY_MAX_ENTRIES = 50;
/** Cap on total retained samples across all snapshots (see capHistory). */
export const HISTORY_MAX_SAMPLES = 40_000_000;

/**
 * Cap a linear history by entry count and total samples so long clips can't
 * balloon memory (at 24kHz a minute of mono audio is ~1.4M floats per
 * snapshot). Trimming drops the oldest states and the cursor is adjusted so
 * it never points past the retained window. Returns the capped history and
 * the clamped cursor.
 */
export function capHistory(
  history: HistoryEntry[],
  cursor: number
): { history: HistoryEntry[]; cursor: number } {
  let total = 0;
  let cut = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    total += history[i]!.clip.length * history[i]!.clip.channels.length;
    if (total > HISTORY_MAX_SAMPLES) {
      cut = i + 1;
      break;
    }
  }
  cut = Math.max(cut, history.length - HISTORY_MAX_ENTRIES);
  if (cut <= 0) return { history, cursor };
  return { history: history.slice(cut), cursor: Math.max(0, cursor - cut) };
}
