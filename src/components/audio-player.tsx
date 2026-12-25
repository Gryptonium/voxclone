'use client';

import { Download } from 'lucide-react';
import { formatDuration } from '@/lib/client';
import { useAudioPeaks } from '@/lib/use-audio-peaks';
import { Waveform } from '@/components/waveform';

export function AudioPlayer({
  src,
  downloadUrl,
  duration,
  label,
}: {
  src: string;
  downloadUrl?: string;
  duration?: number;
  label?: string;
}) {
  const peaks = useAudioPeaks(src);

  return (
    <div className="flex w-full flex-col gap-2 rounded-xl border bg-paper-100/70 p-3 dark:bg-ink-900/60">
      {/* Real waveform preview from decoded audio */}
      <div
        aria-hidden
        className="flex h-12 items-end overflow-hidden rounded-lg border border-ink-200 bg-ink-950/40 px-2 pb-1.5 dark:border-ink-700"
      >
        {peaks ? (
          <Waveform seed={src} bars={peaks.length} heights={peaks} animated={false} className="h-full w-full" />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-400 dark:text-paper-500">
              {duration !== undefined ? `${formatDuration(duration)} · wave` : 'Audio'}
            </span>
          </div>
        )}
      </div>

      <audio controls preload="metadata" src={src} className="h-10 w-full" aria-label={label ?? 'Audio playback'}>
        Your browser does not support HTML5 audio.
      </audio>
      <div className="flex items-center justify-between gap-3 font-mono text-xs text-ink-500 dark:text-paper-400">
        <span>{duration !== undefined ? `Duration: ${formatDuration(duration)}` : label}</span>
        {downloadUrl && (
          <a
            className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-medium text-ink-700 transition hover:bg-paper-200 dark:border-ink-700 dark:text-paper-200 dark:hover:bg-ink-800"
            href={downloadUrl}
            aria-label="Download AI-generated audio"
          >
            <Download className="h-3.5 w-3.5" aria-hidden />
            Download
          </a>
        )}
      </div>
    </div>
  );
}
