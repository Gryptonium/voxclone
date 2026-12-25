'use client';

import { useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type LabelHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Loader2 } from 'lucide-react';

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

// ------------------------------------------------------------------ Button
type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
type ButtonSize = 'sm' | 'md' | 'lg';

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize; loading?: boolean }) {
  const variantClass: Record<ButtonVariant, string> = {
    primary: 'btn-primary',
    secondary: 'btn-secondary',
    danger: 'btn-danger',
    ghost: 'btn-ghost',
  };
  const sizeClass: Record<ButtonSize, string> = {
    sm: '!px-3 !py-1.5 !text-xs',
    md: '',
    lg: '!px-6 !py-3 !text-base',
  };
  return (
    <button type="button" disabled={disabled || loading} className={cn(variantClass[variant], sizeClass[size], className)} {...rest}>
      {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

// ------------------------------------------------------------------ Field
export function Field({
  label,
  htmlFor,
  hint,
  error,
  required,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <Label htmlFor={htmlFor}>
        {label}
        {required && <span className="ml-0.5 text-rec-500" aria-hidden>*</span>}
      </Label>
      {children}
      {hint && !error && <p className="font-mono text-[11px] text-ink-500 dark:text-paper-400">{hint}</p>}
      {error && (
        <p role="alert" className="text-xs font-medium text-rec-600 dark:text-rec-400">
          {error}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Label
export function Label({ children, ...rest }: LabelHTMLAttributes<HTMLLabelElement>) {
  return (
    <label className="text-sm font-medium text-ink-700 dark:text-paper-200" {...rest}>
      {children}
    </label>
  );
}

// ------------------------------------------------------------------ Inputs
export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  const generatedId = useId();
  const id = props.id ?? generatedId;
  return <input {...props} id={id} className={cn('input', props.className)} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cn('input min-h-28 resize-y', props.className)} />;
}

export function Select({ children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} className={cn('input cursor-pointer', rest.className)}>
      {children}
    </select>
  );
}

// ------------------------------------------------------------------ Card
export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('card', className)}>{children}</div>;
}

// ------------------------------------------------------------------ Badge
type BadgeTone = 'gray' | 'green' | 'amber' | 'red' | 'blue' | 'violet';
const badgeTones: Record<BadgeTone, string> = {
  gray: 'bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-paper-200',
  green: 'bg-meter-100 text-meter-800 dark:bg-meter-900/40 dark:text-meter-300',
  amber: 'bg-signal-100 text-signal-800 dark:bg-signal-900/40 dark:text-signal-300',
  red: 'bg-rec-100 text-rec-800 dark:bg-rec-900/40 dark:text-rec-300',
  blue: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',
  violet: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300',
};

export function Badge({ tone = 'gray', children, className }: { tone?: BadgeTone; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium', badgeTones[tone], className)}>
      {children}
    </span>
  );
}

export function statusTone(status: string): BadgeTone {
  switch (status) {
    case 'ready':
    case 'complete':
    case 'open':
      return 'green';
    case 'pending':
    case 'processing':
    case 'uploaded':
      return 'amber';
    case 'failed':
      return 'red';
    default:
      return 'gray';
  }
}

/**
 * Provider-aware hint shown next to a failed clone's error so the user knows
 * what to check. Local providers share the "is the server running?" framing;
 * hosted providers point at the account/key instead.
 */
export function providerErrorHint(providerName?: string | null): string {
  switch (providerName) {
    case 'selfhosted':
      return "The voice server couldn't complete the clone — check that the local voice server is running, then retry.";
    case 'elevenlabs':
      return "The voice provider couldn't complete the clone — check your ElevenLabs API key and account status, then retry.";
    default:
      return "The voice provider couldn't complete the clone. Check the provider configuration, then retry.";
  }
}

// ------------------------------------------------------------------ Tooltip
export function Tooltip({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <span className={cn('group relative inline-flex', className)}>
      <span aria-describedby={id}>{children}</span>
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1.5 w-max max-w-xs -translate-x-1/2 rounded-md bg-ink-900 px-2 py-1 text-xs font-normal normal-case tracking-normal text-paper-50 opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 dark:bg-paper-100 dark:text-ink-900"
      >
        {label}
      </span>
    </span>
  );
}

// ------------------------------------------------------------------ Spinner
export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('h-5 w-5 animate-spin text-signal-600 dark:text-signal-400', className)} aria-hidden />;
}

export function FullPageLoader({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-ink-500 dark:text-paper-400">
      <Spinner className="h-8 w-8" />
      <p className="text-sm" role="status">
        {label}
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ Progress
export function Progress({
  value,
  max = 100,
  className,
  label,
}: {
  value: number;
  max?: number;
  className?: string;
  /** Accessible name for the progressbar (screen readers). */
  label?: string;
}) {
  const pct = Math.min(100, Math.max(0, (value / max) * 100));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={max}
      className={cn('h-2 w-full overflow-hidden rounded-full bg-ink-200 dark:bg-ink-800', className)}
    >
      <div className="h-full rounded-full bg-signal-500 transition-all duration-300" style={{ width: `${pct}%` }} />
    </div>
  );
}

// ------------------------------------------------------------------ EmptyState
export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-ink-300 px-6 py-14 text-center dark:border-ink-700">
      {icon && <div className="text-ink-400 dark:text-paper-500">{icon}</div>}
      <h3 className="font-display text-base font-semibold tracking-tight text-ink-800 dark:text-paper-100">{title}</h3>
      {description && <p className="max-w-sm text-sm text-ink-500 dark:text-paper-400">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
