'use client';

import { Brain, Loader2, CheckCircle2, AlertCircle, Wand2 } from 'lucide-react';
import { cn } from '@/components/ui';
import { DIRECTOR_STATUS_LABELS, type DirectorStatus } from '@/lib/director';

const STATUS_CONFIG: Record<DirectorStatus, { icon: typeof Brain; color: string }> = {
  idle: { icon: Brain, color: 'text-ink-500 dark:text-paper-400' },
  analyzing: { icon: Loader2, color: 'text-signal-500 animate-pulse' },
  'plan-ready': { icon: CheckCircle2, color: 'text-meter-500' },
  generating: { icon: Wand2, color: 'text-signal-500 animate-pulse' },
  assembling: { icon: Loader2, color: 'text-signal-500 animate-pulse' },
  complete: { icon: CheckCircle2, color: 'text-meter-500' },
  error: { icon: AlertCircle, color: 'text-rec-500' },
};

export function DirectorStatusBadge({ status }: { status: DirectorStatus }) {
  const config = STATUS_CONFIG[status];
  const Icon = config.icon;

  return (
    <span className={cn(
      'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium',
      status === 'idle' && 'bg-ink-100 dark:bg-ink-800',
      status === 'analyzing' && 'bg-signal-500/10 dark:bg-signal-500/20',
      status === 'plan-ready' && 'bg-meter-500/10 dark:bg-meter-500/20',
      status === 'generating' && 'bg-signal-500/10 dark:bg-signal-500/20',
      status === 'assembling' && 'bg-signal-500/10 dark:bg-signal-500/20',
      status === 'complete' && 'bg-meter-500/10 dark:bg-meter-500/20',
      status === 'error' && 'bg-rec-500/10 dark:bg-rec-500/20',
    )}>
      <Icon className={cn('h-3.5 w-3.5', config.color)} aria-hidden />
      <span className={config.color}>{DIRECTOR_STATUS_LABELS[status]}</span>
    </span>
  );
}
