'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const DEFAULT_BARS = 56;

/**
 * Fetch + decode audio with the Web Audio API and compute per-bar peak
 * amplitudes (0..1) for waveform previews.
 *
 * Graceful fallbacks:
 * - No Web Audio API → returns null and never throws.
 * - Network error, non-OK status, or decode failure → returns null (caller
 *   keeps showing its fallback UI).
 * - The audio routes 302-redirect to signed URLs; fetch follows redirects,
 *   and cross-origin storage without CORS simply yields null here.
 *
 * Results are cached per URL (and in-flight requests are deduped) so
 * re-renders and repeated visits to the same clip do not re-decode.
 */
export function useAudioPeaks(src: string | undefined | null, bars = DEFAULT_BARS): number[] | null {
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const cacheRef = useRef<Map<string, number[]>>(new Map());
  const inflightRef = useRef<Map<string, Promise<number[] | null>>>(new Map());

  // Peaks depend on both the URL and the requested bar count, so cache/dedup
  // keys must include both to stay correct if callers disagree on bars.
  const key = (url: string) => `${url}|${bars}`;

  const load = useCallback(
    async (url: string): Promise<number[] | null> => {
      const k = key(url);
      const cached = cacheRef.current.get(k);
      if (cached) return cached;

      const inflight = inflightRef.current.get(k);
      if (inflight) return inflight;

      const promise = (async (): Promise<number[] | null> => {
        try {
          const res = await fetch(url, { credentials: 'same-origin' });
          if (!res.ok) return null;
          const arrayBuf = await res.arrayBuffer();
          const result = await decodePeaks(arrayBuf, bars);
          if (result) cacheRef.current.set(k, result);
          return result;
        } catch {
          return null;
        }
      })();

      inflightRef.current.set(k, promise);
      promise.finally(() => {
        inflightRef.current.delete(k);
      });
      return promise;
    },
    [bars]
  );

  useEffect(() => {
    if (!src) {
      setPeaks(null);
      return;
    }
    let cancelled = false;
    load(src).then((result) => {
      if (!cancelled) setPeaks(result);
    });
    return () => {
      cancelled = true;
    };
  }, [src, load]);

  return peaks;
}

/** Mono-mix an AudioBuffer and return one peak per bar, normalized to 0..1. */
async function decodePeaks(arrayBuf: ArrayBuffer, bars: number): Promise<number[] | null> {
  const Ctor =
    typeof window !== 'undefined' && (window.AudioContext || (window as any).webkitAudioContext);
  if (!Ctor) return null;

  const ctx: AudioContext = new Ctor();
  try {
    const buffer = await ctx.decodeAudioData(arrayBuf);
    const channels = buffer.numberOfChannels;
    const frames = buffer.length;
    if (!frames) return null;

    // Mix down to mono by averaging channels.
    const mono = new Float32Array(frames);
    for (let c = 0; c < channels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < frames; i++) mono[i] += data[i]! / channels;
    }

    // Peak per bar.
    const perBar = new Array<number>(bars).fill(0);
    const step = Math.max(1, Math.floor(frames / bars));
    for (let b = 0; b < bars; b++) {
      const start = b * step;
      const end = b === bars - 1 ? frames : Math.min(frames, start + step);
      let peak = 0;
      for (let i = start; i < end; i++) {
        const v = Math.abs(mono[i]!);
        if (v > peak) peak = v;
      }
      perBar[b] = peak;
    }

    // Normalize so the loudest bar is ~0.95 — keeps quiet clips visible.
    const max = Math.max(...perBar, 1e-6);
    return perBar.map((p) => Math.min(1, (p / max) * 0.95));
  } catch {
    return null;
  } finally {
    // decodeAudioData doesn't need a running context; close to free resources.
    if (ctx.state !== 'closed') void ctx.close().catch(() => {});
  }
}
