'use client';

import { useState } from 'react';
import { Clock, Layers, Sparkles, TrendingUp, Brain, Cpu, GitCompare, Check } from 'lucide-react';
import { Card, Badge, Button } from '@/components/ui';
import { cn } from '@/components/ui';
import { DirectorTimeline } from './director-timeline';
import { SegmentCard } from './segment-card';
import { DirectorStatusBadge } from './director-status-badge';
import type { DeliveryPlan, DirectorSegment, DirectorStatus } from '@/lib/director';
import { capabilitiesForEngine } from '@/lib/providers/capabilities';
import {
  classifyOverallFields,
  classificationLabel,
  type FieldClassification,
} from '@/lib/providers/delivery-classification';

interface DeliveryPlanViewProps {
  plan: DeliveryPlan;
  status: DirectorStatus;
  onSegmentUpdate: (id: number, updates: Partial<DirectorSegment>) => void;
  onSegmentGenerate?: (id: number) => void;
  onSegmentSplit?: (segmentId: number, cursorPosition: number) => void;
  onSegmentMerge?: (segmentId: number) => void;
  /** Compare mode: show deterministic vs intelligent side by side. */
  comparePlan?: DeliveryPlan | null;
  showCompare?: boolean;
  onSelectPlan?: (plan: DeliveryPlan) => void;
  /** TTS engine selected for generation (for capability classification). */
  engine?: string;
}

/** Engine info badge shown in the Director header. */
function EngineInfo({ engine, caps }: { engine: string; caps: ReturnType<typeof capabilitiesForEngine> }) {
  const isPocket = engine === 'pocket';
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] font-medium',
      isPocket
        ? 'bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-paper-400'
        : 'bg-signal-500/10 text-signal-600 dark:bg-signal-500/20 dark:text-signal-400'
    )}>
      {isPocket ? 'Pocket TTS' : 'Pocket TTS'}
      <span className="opacity-60">·</span>
      {isPocket ? 'Fast · CPU' : 'Expressive'}
    </span>
  );
}

/** Small status indicator for an overall delivery field. */
function OverallStatus({ field, classification }: { field: string; classification: FieldClassification }) {
  const label = classificationLabel(classification);
  const muted = classification === 'SEMANTIC_ONLY' || classification === 'IGNORED';
  return (
    <span title={field} className={cn('inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px]',
      muted
        ? 'bg-ink-100 text-ink-400 dark:bg-ink-800 dark:text-paper-500'
        : 'bg-meter-500/10 text-meter-600 dark:bg-meter-500/20 dark:text-meter-400'
    )}>
      {label}
    </span>
  );
}

export function DeliveryPlanView({
  plan,
  status,
  onSegmentUpdate,
  onSegmentGenerate,
  onSegmentSplit,
  onSegmentMerge,
  comparePlan,
  showCompare,
  onSelectPlan,
  engine = 'pocket',
}: DeliveryPlanViewProps) {
  const caps = capabilitiesForEngine(engine);
  const overallClass = classifyOverallFields(caps);
  const [activeSegmentId, setActiveSegmentId] = useState<number | undefined>(
    plan.segments[0]?.id
  );
  const [selectedSide, setSelectedSide] = useState<'deterministic' | 'intelligent' | null>(null);

  const formatDuration = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
          <Sparkles className="h-4 w-4 text-signal-500" aria-hidden />
          Director Plan
          {plan.engine === 'intelligent' && (
            <Badge tone="blue" className="ml-2 normal-case">
              <Brain className="mr-1 inline h-3 w-3" />Ollama
              {plan.modelUsed && ` · ${plan.modelUsed}`}
            </Badge>
          )}
          {plan.engine === 'deterministic' && (
            <Badge tone="gray" className="ml-2 normal-case">
              <Cpu className="mr-1 inline h-3 w-3" />Deterministic
            </Badge>
          )}
        </h2>
        <div className="flex items-center gap-3">
          {plan.analysisTimeMs !== undefined && plan.analysisTimeMs > 0 && (
            <span className="font-mono text-xs text-ink-400 dark:text-paper-500">
              Analyzed in {(plan.analysisTimeMs / 1000).toFixed(1)}s
            </span>
          )}
          <DirectorStatusBadge status={status} />
          <EngineInfo engine={engine} caps={caps} />
        </div>
      </div>

      {/* Overall delivery summary */}
      <Card className="p-4">
        <h3 className="mb-3 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
          Overall Delivery
        </h3>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Style</dt>
            <dd className="mt-0.5 font-medium">{plan.overall.style} <OverallStatus field="style" classification={overallClass.style} /></dd>
          </div>
          <div>
            <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Pace</dt>
            <dd className="mt-0.5 font-medium">{plan.overall.pace} <OverallStatus field="pace" classification={overallClass.pace} /></dd>
          </div>
          <div>
            <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Energy</dt>
            <dd className="mt-0.5 font-medium">{plan.overall.energy} <OverallStatus field="energy" classification={overallClass.energy} /></dd>
          </div>
          <div>
            <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Expressiveness</dt>
            <dd className="mt-0.5 font-medium">{plan.overall.expressiveness} <OverallStatus field="expressiveness" classification={overallClass.expressiveness} /></dd>
          </div>
        </dl>
        {plan.overall.speed !== undefined && (
          <div className="mt-2 flex items-center gap-2 text-sm">
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Speed</span>
            <span className="font-medium">{plan.overall.speed}×</span>
            <OverallStatus field="speed" classification={overallClass.speed} />
          </div>
        )}
        {plan.overall.exaggeration !== undefined && (
          <div className="mt-1 flex items-center gap-2 text-sm">
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Exaggeration</span>
            <span className="font-medium">{plan.overall.exaggeration}</span>
            <OverallStatus field="exaggeration" classification={overallClass.exaggeration} />
          </div>
        )}
        {plan.overall.cfgWeight !== undefined && (
          <div className="mt-1 flex items-center gap-2 text-sm">
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">CFG Weight</span>
            <span className="font-medium">{plan.overall.cfgWeight}</span>
            <OverallStatus field="cfgWeight" classification={overallClass.cfgWeight} />
          </div>
        )}

        {/* Stats row */}
        <div className="mt-4 flex flex-wrap gap-4 border-t border-ink-100 pt-3 dark:border-ink-800">
          <div className="flex items-center gap-1.5 text-xs text-ink-500 dark:text-paper-400">
            <Layers className="h-3.5 w-3.5" aria-hidden />
            <span>{plan.segments.length} segments</span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-ink-500 dark:text-paper-400">
            <Clock className="h-3.5 w-3.5" aria-hidden />
            <span>~{formatDuration(plan.estimatedDurationSeconds)}</span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-ink-500 dark:text-paper-400">
            <TrendingUp className="h-3.5 w-3.5" aria-hidden />
            <span>{plan.script.split(/\s+/).length} words</span>
          </div>
        </div>
      </Card>

      {/* Compare Mode */}
      {showCompare && (
        <Card className="p-4">
          <h3 className="mb-3 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
            <GitCompare className="h-3.5 w-3.5" aria-hidden />
            Compare Analysis
          </h3>

          <div className="grid gap-3 sm:grid-cols-2">
            {/* Deterministic */}
            <button
              onClick={() => {
                setSelectedSide('deterministic');
                onSelectPlan?.(plan);
              }}
              className={cn(
                'rounded-lg border p-3 text-left transition-all',
                selectedSide === 'deterministic'
                  ? 'border-signal-400 bg-signal-500/5'
                  : 'border-ink-200 hover:border-ink-300 dark:border-ink-700 dark:hover:border-ink-600'
              )}
            >
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <Cpu className="h-3.5 w-3.5 text-ink-500" aria-hidden />
                  Deterministic
                </span>
                {selectedSide === 'deterministic' && (
                  <Check className="h-4 w-4 text-signal-500" aria-hidden />
                )}
              </div>
              <dl className="space-y-1 text-xs text-ink-500 dark:text-paper-400">
                <div className="flex justify-between"><dt>Segments:</dt><dd className="font-medium text-ink-700 dark:text-paper-200">{plan.segments.length}</dd></div>
                <div className="flex justify-between"><dt>Style:</dt><dd className="font-medium text-ink-700 dark:text-paper-200">{plan.overall.style}</dd></div>
                <div className="flex justify-between"><dt>Speed:</dt><dd className="font-medium text-ink-700 dark:text-paper-200">{plan.overall.speed}×</dd></div>
                <div className="flex justify-between"><dt>Duration:</dt><dd className="font-medium text-ink-700 dark:text-paper-200">~{formatDuration(plan.estimatedDurationSeconds)}</dd></div>
                {plan.analysisTimeMs !== undefined && (
                  <div className="flex justify-between"><dt>Analyzed in:</dt><dd className="font-medium text-ink-700 dark:text-paper-200">{(plan.analysisTimeMs / 1000).toFixed(1)}s</dd></div>
                )}
              </dl>
            </button>

            {/* Intelligent */}
            <button
              onClick={() => {
                if (comparePlan) {
                  setSelectedSide('intelligent');
                  onSelectPlan?.(comparePlan);
                }
              }}
              disabled={!comparePlan}
              className={cn(
                'rounded-lg border p-3 text-left transition-all',
                !comparePlan && 'opacity-50 cursor-not-allowed',
                selectedSide === 'intelligent'
                  ? 'border-signal-400 bg-signal-500/5'
                  : 'border-ink-200 hover:border-ink-300 dark:border-ink-700 dark:hover:border-ink-600'
              )}
            >
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <Brain className="h-3.5 w-3.5 text-signal-500" aria-hidden />
                  Intelligent {comparePlan?.modelUsed && `(${comparePlan.modelUsed})`}
                </span>
                {selectedSide === 'intelligent' && (
                  <Check className="h-4 w-4 text-signal-500" aria-hidden />
                )}
              </div>
              {comparePlan ? (
                <dl className="space-y-1 text-xs text-ink-500 dark:text-paper-400">
                  <div className="flex justify-between"><dt>Segments:</dt><dd className="font-medium text-ink-700 dark:text-paper-200">{comparePlan.segments.length}</dd></div>
                  <div className="flex justify-between"><dt>Style:</dt><dd className="font-medium text-ink-700 dark:text-paper-200">{comparePlan.overall.style}</dd></div>
                  <div className="flex justify-between"><dt>Speed:</dt><dd className="font-medium text-ink-700 dark:text-paper-200">{comparePlan.overall.speed}×</dd></div>
                  <div className="flex justify-between"><dt>Duration:</dt><dd className="font-medium text-ink-700 dark:text-paper-200">~{formatDuration(comparePlan.estimatedDurationSeconds)}</dd></div>
                  {comparePlan.analysisTimeMs !== undefined && (
                    <div className="flex justify-between"><dt>Analyzed in:</dt><dd className="font-medium text-ink-700 dark:text-paper-200">{(comparePlan.analysisTimeMs / 1000).toFixed(1)}s</dd></div>
                  )}
                </dl>
              ) : (
                <p className="text-xs text-ink-400 dark:text-paper-500">Ollama unavailable</p>
              )}
            </button>
          </div>

          {/* Key differences */}
          {comparePlan ? (
            <div className="mt-3 border-t border-ink-100 pt-3 dark:border-ink-800">
              <p className="mb-1 text-xs font-medium text-ink-500 dark:text-paper-400">Key Differences</p>
              <ul className="space-y-0.5 text-xs text-ink-600 dark:text-paper-300">
                {plan.segments.length !== comparePlan.segments.length && (
                  <li>• Segments: {plan.segments.length} (deterministic) vs {comparePlan.segments.length} (intelligent)</li>
                )}
                {plan.overall.style !== comparePlan.overall.style && (
                  <li>• Style: &quot;{plan.overall.style}&quot; vs &quot;{comparePlan.overall.style}&quot;</li>
                )}
                {plan.overall.speed !== comparePlan.overall.speed && (
                  <li>• Speed: {plan.overall.speed}× vs {comparePlan.overall.speed}×</li>
                )}
                {Math.abs(plan.estimatedDurationSeconds - comparePlan.estimatedDurationSeconds) > 3 && (
                  <li>• Duration: ~{formatDuration(plan.estimatedDurationSeconds)} vs ~{formatDuration(comparePlan.estimatedDurationSeconds)}</li>
                )}
              </ul>
            </div>
          ) : (
            <p className="mt-3 border-t border-ink-100 pt-3 text-xs text-ink-400 dark:border-ink-800 dark:text-paper-500">
              Ollama Director was unavailable — using deterministic analysis only.
            </p>
          )}
        </Card>
      )}

      {/* Timeline */}
      <DirectorTimeline
        segments={plan.segments}
        activeSegmentId={activeSegmentId}
        onSegmentClick={setActiveSegmentId}
      />

      {/* Engine delivery mapping summary */}
      <Card className="p-3">
        <h3 className="mb-2 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
          Engine Delivery Mapping
        </h3>
        <p className="text-xs text-ink-500 dark:text-paper-400 mb-2">
          Selected engine: <span className="font-medium">{engine === 'pocket' ? 'Pocket TTS' : 'Pocket TTS'}</span>
        </p>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <p className="font-medium text-meter-600 dark:text-meter-400 mb-1">Applied</p>
            <ul className="space-y-0.5 text-ink-600 dark:text-paper-300">
              {overallClass.speed === 'SUPPORTED' && <li key="speed">Speed</li>}
              {overallClass.exaggeration === 'SUPPORTED' && <li key="exaggeration">Exaggeration</li>}
              {overallClass.cfgWeight === 'SUPPORTED' && <li key="cfgWeight">CFG Weight</li>}
              {caps.pitchShift && <li key="pitch">Pitch (post-processing)</li>}
            </ul>
          </div>
          <div>
            <p className="font-medium text-ink-500 dark:text-paper-400 mb-1">Semantic guidance</p>
            <ul className="space-y-0.5 text-ink-600 dark:text-paper-300">
              {overallClass.style === 'SEMANTIC_ONLY' && <li key="style">Style</li>}
              {overallClass.pace === 'SEMANTIC_ONLY' && <li key="pace">Pace</li>}
              {overallClass.energy === 'SEMANTIC_ONLY' && <li key="energy-se">Energy</li>}
              {overallClass.expressiveness === 'SEMANTIC_ONLY' && <li key="expr">Expressiveness</li>}
            </ul>
          </div>
        </div>
        {(overallClass.speed === 'IGNORED' || overallClass.exaggeration === 'IGNORED' || overallClass.cfgWeight === 'IGNORED') && (
          <p className="mt-2 text-xs text-ink-400 dark:text-paper-500">
            Not applied by Pocket TTS:{' '}
            {[overallClass.speed, overallClass.exaggeration, overallClass.cfgWeight].filter(c => c === 'IGNORED').length > 0
              ? ['Speed', 'Exaggeration', 'CFG Weight'].filter((n, i) => [overallClass.speed, overallClass.exaggeration, overallClass.cfgWeight][i] === 'IGNORED').join(', ')
              : 'none'}
          </p>
        )}
      </Card>

      {/* Segment cards */}
      <div>
        <h3 className="mb-3 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
          Segments
        </h3>
        <div className="flex flex-col gap-3">
          {plan.segments.map((segment, index) => (
            <SegmentCard
              key={segment.id}
              segment={segment}
              onUpdate={onSegmentUpdate}
              onGenerate={onSegmentGenerate}
              onSplit={onSegmentSplit}
              onMerge={onSegmentMerge}
              isActive={segment.id === activeSegmentId}
              isFirst={index === 0}
              isLast={index === plan.segments.length - 1}
              engine={engine}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
