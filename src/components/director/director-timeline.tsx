'use client';

import { cn } from '@/components/ui';
import { SEGMENT_PURPOSE_LABELS, SEGMENT_PURPOSE_COLORS, type DirectorSegment } from '@/lib/director';

interface DirectorTimelineProps {
  segments: DirectorSegment[];
  activeSegmentId?: number;
  onSegmentClick: (id: number) => void;
}

const PURPOSE_BAR_HEIGHTS: Record<string, string> = {
  introduction: 'h-8',
  welcome: 'h-7',
  explanation: 'h-6',
  definition: 'h-7',
  'technical-concept': 'h-8',
  'key-concept': 'h-10',
  'technical-term': 'h-7',
  example: 'h-5',
  comparison: 'h-6',
  question: 'h-6',
  warning: 'h-9',
  instruction: 'h-7',
  transition: 'h-4',
  summary: 'h-7',
  conclusion: 'h-8',
  'call-to-action': 'h-9',
  motivational: 'h-7',
  general: 'h-5',
};

const STATUS_COLORS: Record<string, string> = {
  pending: 'bg-ink-200 dark:bg-ink-700',
  generating: 'bg-signal-400 dark:bg-signal-500 animate-pulse',
  complete: 'bg-meter-400 dark:bg-meter-500',
  cached: 'bg-emerald-400 dark:bg-emerald-500',
  error: 'bg-rec-400 dark:bg-rec-500',
};

export function DirectorTimeline({ segments, activeSegmentId, onSegmentClick }: DirectorTimelineProps) {
  if (segments.length === 0) return null;

  // Group consecutive segments by purpose for visual regions
  const regions: { purpose: string; startId: number; endId: number; count: number; hasGenerated: boolean; hasError: boolean }[] = [];
  let currentRegion: { purpose: string; startId: number; endId: number; count: number; hasGenerated: boolean; hasError: boolean } | null = null;

  for (const seg of segments) {
    const hasGenerated = seg.status === 'complete' || seg.status === 'cached';
    const hasError = seg.status === 'error';

    if (!currentRegion || currentRegion.purpose !== seg.purpose) {
      if (currentRegion) regions.push(currentRegion);
      currentRegion = { purpose: seg.purpose, startId: seg.id, endId: seg.id, count: 1, hasGenerated, hasError };
    } else {
      currentRegion.endId = seg.id;
      currentRegion.count += 1;
      currentRegion.hasGenerated = currentRegion.hasGenerated || hasGenerated;
      currentRegion.hasError = currentRegion.hasError || hasError;
    }
  }
  if (currentRegion) regions.push(currentRegion);

  return (
    <div className="rounded-xl border border-ink-200 bg-white p-4 dark:border-ink-800 dark:bg-ink-950">
      <h3 className="mb-3 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
        Timeline
      </h3>

      {/* Region bars */}
      <div className="flex gap-1">
        {regions.map((region) => {
          const widthPercent = (region.count / segments.length) * 100;
          const isActive = segments
            .filter((s) => s.id >= region.startId && s.id <= region.endId)
            .some((s) => s.id === activeSegmentId);

          return (
            <button
              key={`${region.purpose}-${region.startId}`}
              onClick={() => onSegmentClick(region.startId)}
              className={cn(
                'group relative flex flex-col items-center rounded-lg transition-all',
                'hover:ring-2 hover:ring-signal-400',
                isActive && 'ring-2 ring-signal-500',
              )}
              style={{ width: `${Math.max(widthPercent, 8)}%` }}
              title={`${SEGMENT_PURPOSE_LABELS[region.purpose as keyof typeof SEGMENT_PURPOSE_LABELS] ?? region.purpose} (${region.count} segment${region.count > 1 ? 's' : ''})`}
            >
              <div
                className={cn(
                  'w-full rounded-md transition-all',
                  PURPOSE_BAR_HEIGHTS[region.purpose] ?? 'h-5',
                  isActive
                    ? 'bg-signal-500 dark:bg-signal-400'
                    : region.hasGenerated && !region.hasError
                      ? 'bg-meter-300 dark:bg-meter-600'
                      : region.hasError
                        ? 'bg-rec-300 dark:bg-rec-600'
                        : 'bg-ink-200 group-hover:bg-ink-300 dark:bg-ink-700 dark:group-hover:bg-ink-600',
                )}
              />
              <span className="mt-1 truncate text-[9px] font-medium text-ink-500 dark:text-paper-400">
                {SEGMENT_PURPOSE_LABELS[region.purpose as keyof typeof SEGMENT_PURPOSE_LABELS] ?? region.purpose}
              </span>
            </button>
          );
        })}
      </div>

      {/* Segment status markers */}
      <div className="mt-2 flex gap-0.5">
        {segments.map((seg) => (
          <button
            key={seg.id}
            onClick={() => onSegmentClick(seg.id)}
            className={cn(
              'h-1.5 flex-1 rounded-full transition-all',
              seg.id === activeSegmentId
                ? 'bg-signal-500 ring-1 ring-signal-400'
                : STATUS_COLORS[seg.status ?? 'pending'],
            )}
            title={`Segment ${seg.id}: ${seg.purpose} — ${seg.status ?? 'pending'}`}
          />
        ))}
      </div>
    </div>
  );
}
