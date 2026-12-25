'use client';

import { useMemo } from 'react';
import { cn } from '@/components/ui';

/**
 * Deterministic seeded waveform — the studio signature.
 *
 * Renders a row of vertical bars whose heights are derived from a seed string
 * (stable across SSR/client so there is no hydration mismatch) and gently
 * pulses like a live level meter. Fully inert for prefers-reduced-motion.
 */
function seededHeights(seed: string, bars: number): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const rand = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967295;
  };
  return Array.from({ length: bars }, () => 0.2 + rand() * 0.8);
}

export function Waveform({
  seed,
  bars = 40,
  heights,
  className,
  barClassName,
  animated = true,
}: {
  seed: string;
  bars?: number;
  /** Optional live bar values (0..1) from an analyser — replaces the seeded pattern. */
  heights?: number[];
  className?: string;
  barClassName?: string;
  animated?: boolean;
}) {
  const seeded = useMemo(() => seededHeights(seed, bars), [seed, bars]);
  const isLive = heights !== undefined;

  return (
    <div aria-hidden className={cn('flex items-end gap-[3px]', className)}>
      {seeded.map((fallback, i) => {
        const raw = isLive ? heights[i] ?? 0 : fallback;
        const height = Math.min(1, Math.max(0, raw));
        return (
          <span
            key={i}
            className={cn(
              'w-[3px] rounded-full',
              animated && !isLive && 'wf-bar',
              barClassName ?? 'bg-signal-500/70 dark:bg-signal-400/60'
            )}
            style={{
              height: `${height * 100}%`,
              animationDelay: animated && !isLive ? `${(i % 11) * 0.14}s` : undefined,
            }}
          />
        );
      })}
    </div>
  );
}
