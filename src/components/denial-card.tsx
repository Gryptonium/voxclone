'use client';

import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { Button, cn } from '@/components/ui';
import { denialView, denialContextText, asDenial, type DenialInfo } from '@/lib/display';

// ===========================================================================
// M19 — STRUCTURED DENIAL CARD
//
// The one renderer for enforcement denials (Section Z quota UX). Copy derives
// from the server's structured decision via denialView — never from client
// guesses — and quota denials offer a plan-comparison link. M19 has no
// checkout: the link goes to the pricing page and nothing pretends to change
// the user's plan.
// ===========================================================================

export function DenialCard({
  denial,
  className,
}: {
  denial: DenialInfo;
  className?: string;
}) {
  const view = denialView(denial);
  const context = denialContextText(denial);
  const lines = context ? [...view.lines, context] : view.lines;

  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col gap-3 rounded-xl border border-rec-200 bg-rec-50 p-4 text-sm text-rec-800 dark:border-rec-900/60 dark:bg-rec-900/30 dark:text-rec-200',
        className,
      )}
    >
      <p className="flex items-start gap-2 font-medium">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        {view.headline}
      </p>
      {lines.length > 0 && (
        <ul className="flex flex-col gap-1 pl-6">
          {lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {view.action && (
        <div>
          <Link href={view.action.href}>
            <Button variant="secondary" size="sm">
              {view.action.label}
            </Button>
          </Link>
        </div>
      )}
    </div>
  );
}
