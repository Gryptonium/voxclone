'use client';

import { useEffect, useState } from 'react';
import { ScanEye } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { createConsentSource } from '@/lib/posthog-browser.mjs';

type ConsentState = 'unknown' | 'granted' | 'denied';

/**
 * Explicit, withdrawable consent for the optional product analytics / session
 * replay integration. Off (unknown or denied) is the default and never
 * records; only "Allow" turns capture on, and "Turn off" opts out and stops an
 * in-progress recording.
 */
export function AnalyticsConsentCard() {
  const [state, setState] = useState<ConsentState>('unknown');

  useEffect(() => {
    const consent = createConsentSource();
    const read = () => setState(consent.get() as ConsentState);
    read();
    return consent.subscribe(read);
  }, []);

  const choose = (granted: boolean) => {
    const consent = createConsentSource();
    if (granted) consent.grant();
    else consent.deny();
    setState(consent.get() as ConsentState);
  };

  const granted = state === 'granted';

  return (
    <Card className="flex flex-col gap-4 p-6">
      <h2 className="font-display flex items-center gap-2 font-semibold tracking-tight">
        <ScanEye className="h-5 w-5 text-signal-600 dark:text-signal-400" aria-hidden />
        Analytics &amp; session replay
      </h2>
      <p className="text-sm text-ink-600 dark:text-paper-300">
        Optional and off by default. When you turn it on, we record a replay of this browser session so we can see
        where the studio breaks. Text, input values and images are masked, sign-in, account, settings, voice-profile
        and editor pages are never recorded, and request URLs are stripped of their query strings.
      </p>
      <p className="text-sm text-ink-600 dark:text-paper-300">
        Status:{' '}
        <span className="font-medium">
          {granted
            ? 'replay on for this browser'
            : state === 'denied'
              ? 'off — you withdrew consent'
              : 'off — nothing is recorded'}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {granted ? (
          <Button variant="secondary" onClick={() => choose(false)}>
            Turn off and withdraw
          </Button>
        ) : (
          <Button onClick={() => choose(true)}>Allow masked replay</Button>
        )}
      </div>
      <p className="text-xs text-ink-500 dark:text-paper-400">
        Turning it off stops capture immediately and opts this browser out of analytics. Your choice is stored in this
        browser only.
      </p>
    </Card>
  );
}
