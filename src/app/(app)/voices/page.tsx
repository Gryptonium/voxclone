'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Mic2, Plus, RefreshCw } from 'lucide-react';
import { api, ApiClientError, useApi, formatDate } from '@/lib/client';
import { Badge, Button, Card, EmptyState, FullPageLoader, providerErrorHint, statusTone } from '@/components/ui';
import { useToast } from '@/components/toast';

interface Profile {
  id: string;
  name: string;
  speakerName: string;
  status: string;
  providerName: string;
  providerStatus: string | null;
  providerError: string | null;
  sampleCount: number;
  consentConfirmedAt: string | null;
  authorizationType: string | null;
  createdAt: string;
}

export default function VoicesPage() {
  const { data, loading, refresh } = useApi<{ profiles: Profile[] }>('/api/voices');
  const { toast } = useToast();
  const [retryingId, setRetryingId] = useState<string | null>(null);
  if (loading) return <FullPageLoader label="Loading voice profiles…" />;
  const profiles = data?.profiles ?? [];

  // Re-runs the provider clone when the profile is failed (self-heal), or
  // re-checks the provider's status otherwise. The status route returns the
  // post-retry profile, so the toast reflects the actual outcome.
  const retry = async (id: string) => {
    setRetryingId(id);
    try {
      const res = await api<{ profile: { status: string } }>(`/api/voices/${id}/status`, { method: 'POST' });
      refresh();
      if (res?.profile?.status === 'failed') {
        toast('error', 'Clone still failed — check the server and try again.');
      } else {
        toast('success', 'Provider status refreshed.');
      }
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not refresh provider status.');
    } finally {
      setRetryingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Voice profiles</h1>
          <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
            Every profile requires a consent declaration before it can generate speech.
          </p>
        </div>
        <Link href="/voices/new">
          <Button>
            <Plus className="h-4 w-4" aria-hidden />
            New voice profile
          </Button>
        </Link>
      </div>

      {profiles.length === 0 ? (
        <EmptyState
          icon={<Mic2 className="h-10 w-10" aria-hidden />}
          title="No voice profiles yet"
          description="Create your first profile, add voice samples you own or are authorized to use, and confirm consent."
          action={
            <Link href="/voices/new">
              <Button>
                <Plus className="h-4 w-4" aria-hidden />
                Create a voice profile
              </Button>
            </Link>
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {profiles.map((p) => (
            <Card key={p.id} className="flex flex-col gap-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={`/voices/${p.id}`} className="text-lg font-semibold hover:underline">
                  {p.name}
                </Link>
                <Badge tone={statusTone(p.status)}>{p.status}</Badge>
              </div>
              <p className="font-mono text-xs text-ink-500 dark:text-paper-400">Speaker: {p.speakerName}</p>
              {(p.status === 'failed' || p.providerError) && (
                <div role="alert" className="flex flex-col gap-2 rounded-lg bg-rec-50 px-3 py-2.5 dark:bg-rec-900/40">
                  <p className="text-xs leading-relaxed text-rec-700 dark:text-rec-300">
                    <span className="font-semibold">Clone failed:</span>{' '}
                    {p.providerError || 'The provider did not return an error detail.'}
                  </p>
                  <p className="text-xs leading-relaxed text-rec-600/90 dark:text-rec-300/80">{providerErrorHint(p.providerName)}</p>
                  <div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="!text-rec-700 dark:!text-rec-300"
                      onClick={() => retry(p.id)}
                      loading={retryingId === p.id}
                      disabled={retryingId !== null}
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                      Retry clone
                    </Button>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {p.consentConfirmedAt ? (
                  <Badge tone="green">Consent confirmed</Badge>
                ) : (
                  <Badge tone="red">Consent required</Badge>
                )}
                <Badge tone="gray">{p.sampleCount} sample{p.sampleCount === 1 ? '' : 's'}</Badge>
                <Badge tone="gray">Created {formatDate(p.createdAt)}</Badge>
              </div>
              <div className="mt-1 flex gap-2">
                <Link href={`/voices/${p.id}`} className="btn-secondary !px-3 !py-1.5 !text-xs">
                  View details
                </Link>
                {p.status === 'ready' && p.consentConfirmedAt && (
                  <Link href={`/studio?voice=${p.id}`} className="btn-primary !px-3 !py-1.5 !text-xs">
                    Generate with this voice
                  </Link>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
