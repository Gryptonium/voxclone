import Link from 'next/link';
import { Waveform } from '@/components/waveform';
import { cn } from '@/components/ui';

/**
 * Studio wordmark: a miniature live waveform inside a console tile.
 * Replaces the previous Sparkles-in-a-square logo everywhere.
 */
export function Brand({
  href = '/',
  className,
  compact = false,
}: {
  href?: string;
  className?: string;
  compact?: boolean;
}) {
  return (
    <Link href={href} className={cn('group flex items-center gap-2.5', className)}>
      <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-ink-200 bg-ink-950 shadow-sm transition group-hover:border-signal-400 dark:border-ink-700">
        <span className="absolute left-1/2 top-1.5 h-0.5 w-6 -translate-x-1/2 rounded-full bg-signal-500/70" aria-hidden />
        <Waveform seed="voxclone-mark" bars={5} className="h-4 w-6" barClassName="w-[2px] bg-signal-400/90" animated={false} />
      </span>
      {!compact && (
        <span className="flex flex-col leading-none">
          <span className="font-display text-base font-bold tracking-tight text-ink-900 dark:text-paper-50">
            VoxClone<span className="text-signal-600 dark:text-signal-400"> Studio</span>
          </span>
          <span className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.22em] text-ink-400 dark:text-ink-400">
            Consent-gated voice
          </span>
        </span>
      )}
    </Link>
  );
}
