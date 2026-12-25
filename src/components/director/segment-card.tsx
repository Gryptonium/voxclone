'use client';

import { useState } from 'react';
import { Play, Pencil, ChevronDown, ChevronUp, Wand2, RotateCcw, Scissors, Merge, AlertCircle, Check, Clock } from 'lucide-react';
import { Badge, Button, Field, Input, Select } from '@/components/ui';
import { cn } from '@/components/ui';
import { AudioPlayer } from '@/components/audio-player';
import {
  SEGMENT_PURPOSE_LABELS,
  SEGMENT_PURPOSE_COLORS,
  type DirectorSegment,
} from '@/lib/director';
import {
  classifySegmentFields,
  classificationCompact,
  type FieldClassification,
} from '@/lib/providers/delivery-classification';
import { capabilitiesForEngine } from '@/lib/providers/capabilities';

interface SegmentCardProps {
  segment: DirectorSegment;
  onUpdate: (id: number, updates: Partial<DirectorSegment>) => void;
  onGenerate?: (id: number) => void;
  onSplit?: (segmentId: number, cursorPosition: number) => void;
  onMerge?: (segmentId: number) => void;
  isActive?: boolean;
  isFirst?: boolean;
  isLast?: boolean;
  /** TTS engine selected for this generation (for capability classification). */
  engine?: string;
}

const STATUS_ICONS: Record<string, typeof Play> = {
  pending: Clock,
  generating: Wand2,
  complete: Check,
  cached: Check,
  error: AlertCircle,
};

/** Small status badge shown next to a delivery field value. */
function FieldStatus({ field, classification }: { field: string; classification: FieldClassification }) {
  const compact = classificationCompact(classification);
  const muted = classification === 'SEMANTIC_ONLY' || classification === 'IGNORED';
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px]',
      muted
        ? 'bg-ink-100 text-ink-400 dark:bg-ink-800 dark:text-paper-500'
        : 'bg-meter-500/10 text-meter-600 dark:bg-meter-500/20 dark:text-meter-400'
    )}>
      {compact}
    </span>
  );
}

export function SegmentCard({
  segment,
  onUpdate,
  onGenerate,
  onSplit,
  onMerge,
  isActive,
  isFirst = false,
  isLast = false,
  engine = 'pocket',
}: SegmentCardProps) {
  const segmentClass = classifySegmentFields(capabilitiesForEngine(engine));
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState(segment.text);
  const [splitCursor, setSplitCursor] = useState(0);
  const [showSplit, setShowSplit] = useState(false);

  const purposeColor = SEGMENT_PURPOSE_COLORS[segment.purpose];
  const StatusIcon = STATUS_ICONS[segment.status ?? 'pending'] ?? Clock;

  return (
    <div
      className={cn(
        'rounded-xl border transition-all',
        isActive
          ? 'border-signal-400 bg-signal-500/5 dark:border-signal-600 dark:bg-signal-500/10'
          : 'border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-950',
        segment.status === 'complete' && 'border-meter-300 dark:border-meter-700',
        segment.status === 'cached' && 'border-emerald-300 dark:border-emerald-700',
        segment.status === 'error' && 'border-rec-300 dark:border-rec-700',
      )}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 p-4">
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-ink-400 dark:text-paper-500">
              SEGMENT {segment.id}
            </span>
            <Badge className={cn('normal-case', purposeColor)}>
              {SEGMENT_PURPOSE_LABELS[segment.purpose]}
            </Badge>
            {segment.status === 'complete' && (
              <Badge tone="green" className="normal-case">Generated</Badge>
            )}
            {segment.status === 'cached' && (
              <Badge tone="green" className="normal-case">Cached</Badge>
            )}
            {segment.status === 'generating' && (
              <Badge tone="blue" className="normal-case">Generating…</Badge>
            )}
            {segment.status === 'error' && (
              <Badge tone="red" className="normal-case">Failed</Badge>
            )}
          </div>

          {editing ? (
            <div className="flex gap-2">
              <textarea
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                className="input min-h-16 flex-1 resize-y text-sm"
                rows={3}
              />
              <div className="flex flex-col gap-1">
                <Button
                  size="sm"
                  onClick={() => {
                    onUpdate(segment.id, { text: editText });
                    setEditing(false);
                  }}
                >
                  Save
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setEditText(segment.text);
                    setEditing(false);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-sm text-ink-700 dark:text-paper-200">
              &ldquo;{segment.text}&rdquo;
            </p>
          )}
        </div>

        <div className="flex items-center gap-1">
          <StatusIcon
            className={cn(
              'h-4 w-4',
              segment.status === 'complete' && 'text-meter-500',
              segment.status === 'cached' && 'text-emerald-500',
              segment.status === 'generating' && 'text-signal-500 animate-pulse',
              segment.status === 'error' && 'text-rec-500',
              segment.status === 'pending' && 'text-ink-400',
            )}
            aria-hidden
          />
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setExpanded(!expanded)}
            aria-label={expanded ? 'Collapse' : 'Expand'}
          >
            {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </Button>
        </div>
      </div>

      {/* Delivery summary (always visible) */}        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pb-3 text-xs text-ink-500 dark:text-paper-400">
          <span>Tone: <strong className="text-ink-700 dark:text-paper-200">{segment.tone}</strong></span>
          <FieldStatus field="tone" classification={segmentClass.tone} />
          <span>Speed: <strong className="text-ink-700 dark:text-paper-200">{segment.speed}×</strong></span>
          <FieldStatus field="speed" classification={segmentClass.speed} />
          <span>Energy: <strong className="text-ink-700 dark:text-paper-200">{segment.energy}</strong></span>
          <FieldStatus field="energy" classification={segmentClass.energy} />
          {segment.pauseAfterMs > 0 && (
            <>
              <span>Pause: <strong className="text-ink-700 dark:text-paper-200">{segment.pauseAfterMs}ms</strong></span>
              <FieldStatus field="pauseAfterMs" classification={segmentClass.pauseAfterMs} />
            </>
          )}
          {segment.generationTimeMs !== undefined && segment.generationTimeMs > 0 && (
            <span>Gen: <strong className="text-ink-700 dark:text-paper-200">{(segment.generationTimeMs / 1000).toFixed(1)}s</strong></span>
          )}
        </div>

      {/* Rationale (shown when available from intelligent analysis) */}
      {segment.rationale && (
        <div className="border-t border-ink-100 px-4 py-2 dark:border-ink-800">
          <p className="text-xs italic text-ink-400 dark:text-paper-500">
            💬 {segment.rationale}
          </p>
        </div>
      )}

      {/* Audio preview (shown when segment is generated) */}
      {(segment.status === 'complete' || segment.status === 'cached') && segment.audioUrl && (
        <div className="border-t border-ink-100 px-4 py-3 dark:border-ink-800">
          <AudioPlayer
            src={segment.audioUrl}
            duration={segment.audioDuration}
            label={`Segment ${segment.id}`}
          />
        </div>
      )}

      {/* Error display */}
      {segment.status === 'error' && segment.generationError && (
        <div className="border-t border-ink-100 px-4 py-2 dark:border-ink-800">
          <p className="rounded-lg bg-rec-50 px-3 py-2 text-xs text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
            <AlertCircle className="mr-1 inline h-3 w-3" aria-hidden />
            {segment.generationError}
          </p>
        </div>
      )}

      {/* Expanded controls */}
      {expanded && (
        <div className="border-t border-ink-100 px-4 py-4 dark:border-ink-800">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Speed" htmlFor={`speed-${segment.id}`}>
              <Input
                id={`speed-${segment.id}`}
                type="number"
                min={0.5}
                max={1.5}
                step={0.05}
                value={segment.speed}
                onChange={(e) => onUpdate(segment.id, { speed: Number(e.target.value) })}
              />
              <FieldStatus field="speed" classification={segmentClass.speed} />
            </Field>

            <Field label="Tone" htmlFor={`tone-${segment.id}`}>
              <Select
                id={`tone-${segment.id}`}
                value={segment.tone}
                onChange={(e) => onUpdate(segment.id, { tone: e.target.value })}
              >
                <option value="welcoming">Welcoming</option>
                <option value="explanatory">Explanatory</option>
                <option value="emphatic">Emphatic</option>
                <option value="precise">Precise</option>
                <option value="illustrative">Illustrative</option>
                <option value="engaging">Engaging</option>
                <option value="serious">Serious</option>
                <option value="connective">Connective</option>
                <option value="recap">Recap</option>
                <option value="closing">Closing</option>
                <option value="neutral">Neutral</option>
              </Select>
            </Field>

            <Field label="Energy" htmlFor={`energy-${segment.id}`}>
              <Select
                id={`energy-${segment.id}`}
                value={segment.energy}
                onChange={(e) => onUpdate(segment.id, { energy: e.target.value })}
              >
                <option value="Low">Low</option>
                <option value="Medium-Low">Medium-Low</option>
                <option value="Medium">Medium</option>
                <option value="Medium-High">Medium-High</option>
                <option value="High">High</option>
              </Select>
              <FieldStatus field="energy" classification={segmentClass.energy} />
            </Field>

            <Field label="Pause After (ms)" htmlFor={`pause-${segment.id}`}>
              <Input
                id={`pause-${segment.id}`}
                type="number"
                min={0}
                max={2000}
                step={50}
                value={segment.pauseAfterMs}
                onChange={(e) => onUpdate(segment.id, { pauseAfterMs: Number(e.target.value) })}
              />
              <FieldStatus field="pauseAfterMs" classification={segmentClass.pauseAfterMs} />
            </Field>

            <Field label="Exaggeration" htmlFor={`exaggeration-${segment.id}`} hint="0-1, higher = more expressive">
              <Input
                id={`exaggeration-${segment.id}`}
                type="number"
                min={0}
                max={1}
                step={0.05}
                value={segment.exaggeration ?? 0.5}
                onChange={(e) => onUpdate(segment.id, { exaggeration: Number(e.target.value) })}
              />
              <FieldStatus field="exaggeration" classification={segmentClass.exaggeration} />
            </Field>

            <Field label="CFG Weight" htmlFor={`cfgweight-${segment.id}`} hint="0-1, higher = follow reference more">
              <Input
                id={`cfgweight-${segment.id}`}
                type="number"
                min={0}
                max={1}
                step={0.05}
                value={segment.cfgWeight ?? 0.5}
                onChange={(e) => onUpdate(segment.id, { cfgWeight: Number(e.target.value) })}
              />
              <FieldStatus field="cfgWeight" classification={segmentClass.cfgWeight} />
            </Field>

            {segment.emphasis.length > 0 && (
              <div className="sm:col-span-2">
                <p className="text-xs font-medium text-ink-500 dark:text-paper-400">Emphasis</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {segment.emphasis.map((word) => (
                    <Badge key={word} tone="amber" className="normal-case">
                      &ldquo;{word}&rdquo;
                    </Badge>
                  ))}
                </div>
                <FieldStatus field="emphasis" classification={segmentClass.emphasis} />
              </div>
            )}
          </div>

          {/* Split UI */}
          {showSplit && (
            <div className="mt-3 rounded-lg border border-ink-200 p-3 dark:border-ink-800">
              <p className="mb-2 text-xs font-medium text-ink-500 dark:text-paper-400">
                Split at character position:
              </p>
              <div className="flex gap-2">
                <Input
                  type="number"
                  min={1}
                  max={segment.text.length - 1}
                  value={splitCursor}
                  onChange={(e) => setSplitCursor(Number(e.target.value))}
                  className="w-24"
                />
                <span className="self-center text-xs text-ink-400">
                  of {segment.text.length}
                </span>
                <Button
                  size="sm"
                  onClick={() => {
                    onSplit?.(segment.id, splitCursor);
                    setShowSplit(false);
                  }}
                >
                  Split Here
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setShowSplit(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setEditText(segment.text);
                setEditing(true);
                setExpanded(false);
              }}
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
              Edit Text
            </Button>
            {onGenerate && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onGenerate(segment.id)}
                disabled={segment.status === 'generating'}
              >
                {segment.status === 'generating' ? (
                  <Wand2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : segment.status === 'complete' || segment.status === 'cached' ? (
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden />
                )}
                {segment.status === 'generating'
                  ? 'Generating…'
                  : segment.status === 'complete' || segment.status === 'cached'
                    ? 'Regenerate'
                    : 'Generate'}
              </Button>
            )}
            {onSplit && !showSplit && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShowSplit(true)}
              >
                <Scissors className="h-3.5 w-3.5" aria-hidden />
                Split
              </Button>
            )}
            {onMerge && !isLast && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onMerge(segment.id)}
              >
                <Merge className="h-3.5 w-3.5" aria-hidden />
                Merge ↓
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
