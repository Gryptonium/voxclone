'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { MonitorDown } from 'lucide-react';
import { Button, EmptyState, FullPageLoader } from '@/components/ui';
import { useApi } from '@/lib/client';

// ===========================================================================
// M19b — NODE-ONLY FEATURE GATE
//
// Pages whose APIs need the Node runtime (disk, ffmpeg, local engines) show
// this card on the hosted site instead of a page full of 503s. The server
// enforces the same rule (requireNodeRuntime), so a failed config fetch
// renders the page and lets the APIs answer.
// ===========================================================================

export function HostedGate({ feature, children }: { feature: string; children: ReactNode }) {
  const { data, loading } = useApi<{ config: { hosted?: boolean } }>('/api/config');

  if (loading) return <FullPageLoader />;
  if (!data?.config.hosted) return <>{children}</>;

  return (
    <EmptyState
      icon={<MonitorDown className="h-8 w-8" aria-hidden />}
      title={`${feature} is not available on the hosted site`}
      description="Use the desktop app or a self-hosted server for this feature."
      action={
        <Link href="/studio">
          <Button variant="secondary" size="sm">
            Back to Studio
          </Button>
        </Link>
      }
    />
  );
}
