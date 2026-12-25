'use client';

import Link from 'next/link';
import {
  AudioWaveform,
  Database,
  FileAudio,
  Mic2,
  Plus,
  RefreshCw,
  Scissors,
  Sparkles,
} from 'lucide-react';
import { api, formatBytes, formatDateTime, formatDuration, useApi, useSession, ApiClientError } from '@/lib/client';
import {
  estimateGenerationProgress,
  formatCalibrationSummary,
  MIN_CALIBRATION_SAMPLES,
  type SynthesisCalibration,
  type SynthesisQuality,
} from '@/lib/synthesis-progress';
import { Badge, Button, Card, EmptyState, FullPageLoader, Progress, Spinner, statusTone } from '@/components/ui';
import { SubscriptionUsageCard } from '@/components/subscription-usage-card';
import { useToast } from '@/components/toast';
import { useEffect, useState } from 'react';

interface Profile {
  id: string;
  name: string;
  speakerName: string;
  status: string;
  providerStatus: string | null;
  sampleCount: number;
  consentConfirmedAt: string | null;
  createdAt: string;
}

interface Generation {
  id: string;
  text: string;
  voiceProfileName: string | null;
  status: string;
  outputFormat: string;
  durationSeconds: number;
  sizeBytes: number;
  textLength: number;
  providerName: string;
  quality: SynthesisQuality;
  parentGenerationId: string | null;
  createdAt: string;
}

export default function DashboardPage() {
  const { user } = useSession();
  const { data: voicesData, loading: voicesLoading, refresh: refreshVoices } = useApi<{ profiles: Profile[] }>('/api/voices');
  const { data: usageData } = useApi<{ usage: { generations: number; audioSeconds: number; storageBytes: number; monthlyGenerationLimit: number; storageQuotaBytes: number } }>('/api/usage');
  const { data: genData, loading: genLoading } = useApi<{
    items: Generation[];
    estimate?: SynthesisCalibration;
  }>('/api/generations?limit=5');
  const [genItems, setGenItems] = useState<Generation[]>([]);
  // Measured throughput from the generations endpoint, so the in-flight
  // progress estimate for local jobs uses real steps-per-second.
  const [calibration, setCalibration] = useState<SynthesisCalibration | undefined>(undefined);
  const { toast } = useToast();
  const [refreshingId, setRefreshingId] = useState<string | null>(null);

  const profiles = voicesData?.profiles ?? [];
  const usage = usageData?.usage;
  // genItems mirrors the fetched list, updated in place by the silent poll so
  // the progress bar advances without ever flipping the section into a
  // loading spinner (useApi.refresh would set loading=true on every tick).
  const generations = genItems.length > 0 ? genItems : genData?.items ?? [];
  useEffect(() => {
    if (genData?.estimate) setCalibration(genData.estimate);
  }, [genData]);
  const hasProcessing = generations.some((g) => g.status === 'processing');
  // The calibration status line only makes sense when the recent list contains
  // local-provider jobs (or the calibration is already measured, which can
  // only come from completed local generations) — hosted providers don't use it.
  // Historical 'f5tts' rows count as local — they keep the measured local
  // calibration meaningful for archival dashboards.
  const hasLocalGenerations = generations.some((g) => g.providerName === 'f5tts' || g.providerName === 'selfhosted');
  const showCalibrationStatus = hasLocalGenerations || Boolean(calibration?.measured);

  // While any generation is still synthesizing, poll silently so the badge and
  // progress bar update live without disturbing the page.
  useEffect(() => {
    if (!hasProcessing) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await api<{ items: Generation[]; estimate?: SynthesisCalibration }>('/api/generations?limit=5');
        if (!cancelled) {
          setGenItems(res.items);
          if (res.estimate) setCalibration(res.estimate);
        }
      } catch {
        // Keep the current list on transient failures; the next tick retries.
      }
    };
    const t = setInterval(() => void poll(), 5000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [hasProcessing]);

  const refreshStatus = async (id: string) => {
    setRefreshingId(id);
    try {
      await api(`/api/voices/${id}/status`, { method: 'POST' });
      refreshVoices();
      toast('success', 'Provider status refreshed.');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not refresh status.');
    } finally {
      setRefreshingId(null);
    }
  };

  if (voicesLoading) return <FullPageLoader label="Loading your dashboard…" />;

  const readyCount = profiles.filter((p) => p.status === 'ready').length;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Dashboard</h1>
            {user?.role === 'admin' && (
              <Badge tone="violet">Administrator</Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
            {user?.role === 'admin'
              ? 'Administrator accounts are exempt from generation limits and storage quota.'
              : 'Manage your consented voice profiles, generation history, and usage.'}
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/voices/new">
            <Button>
              <Plus className="h-4 w-4" aria-hidden />
              New voice profile
            </Button>
          </Link>
          <Link href="/studio">
            <Button variant="secondary">
              <AudioWaveform className="h-4 w-4" aria-hidden />
              Open studio
            </Button>
          </Link>
        </div>
      </div>

      {/* Stat cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-ink-200 bg-ink-950 text-signal-400 dark:border-ink-700">
              <Mic2 className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <p className="font-display text-2xl font-bold">{profiles.length}</p>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Voice profiles</p>
            </div>
          </div>
        </Card>
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-meter-500/30 bg-meter-500/10 text-meter-500">
              <Sparkles className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <p className="font-display text-2xl font-bold">{readyCount}</p>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Ready to generate</p>
            </div>
          </div>
        </Card>
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-ink-200 bg-ink-950 text-signal-400 dark:border-ink-700">
              <FileAudio className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <p className="font-display text-2xl font-bold">
                {usage
                  ? user?.role === 'admin'
                    ? `${usage.generations} · unlimited`
                    : `${usage.generations} / ${usage.monthlyGenerationLimit}`
                  : '—'}
              </p>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Generations this month</p>
            </div>
          </div>
        </Card>
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-ink-200 bg-ink-950 text-signal-400 dark:border-ink-700">
              <Database className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <p className="font-display text-2xl font-bold">{usage ? formatBytes(usage.storageBytes) : '—'}</p>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Storage used</p>
            </div>
          </div>
        </Card>
      </div>

      {/* M19: subscription usage — plan, generation minutes, voices, reset date */}
      <SubscriptionUsageCard />

      {/* Voice profiles */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">Voice profiles</h2>
          <Link href="/voices" className="font-mono text-xs font-medium uppercase tracking-[0.14em] text-signal-600 hover:underline dark:text-signal-400">
            View all
          </Link>
        </div>
        {profiles.length === 0 ? (
          <EmptyState
            icon={<Mic2 className="h-10 w-10" aria-hidden />}
            title="No voice profiles yet"
            description="Create a profile, upload or record voice samples you own, and confirm consent to start generating."
            action={
              <Link href="/voices/new">
                <Button>
                  <Plus className="h-4 w-4" aria-hidden />
                  Create your first voice
                </Button>
              </Link>
            }
          />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {profiles.map((p) => (
              <Card key={p.id} className="flex items-center justify-between gap-4 p-5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/voices/${p.id}`} className="font-semibold hover:underline">
                      {p.name}
                    </Link>
                    <Badge tone={statusTone(p.status)}>{p.status}</Badge>
                    {p.consentConfirmedAt ? (
                      <Badge tone="green">Consented</Badge>
                    ) : (
                      <Badge tone="red">No consent</Badge>
                    )}
                  </div>
                  <p className="mt-1 truncate font-mono text-xs text-ink-500 dark:text-paper-400">
                    {p.speakerName} · {p.sampleCount} sample{p.sampleCount === 1 ? '' : 's'} · created{' '}
                    {formatDateShort(p.createdAt)}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Refresh status for ${p.name}`}
                  onClick={() => refreshStatus(p.id)}
                  loading={refreshingId === p.id}
                  disabled={refreshingId !== null}
                >
                  <RefreshCw className="h-4 w-4" aria-hidden />
                </Button>
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* Recent generations */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">Recent generations</h2>
          <Link href="/history" className="font-mono text-xs font-medium uppercase tracking-[0.14em] text-signal-600 hover:underline dark:text-signal-400">
            View all
          </Link>
        </div>
        {showCalibrationStatus && calibration && (
          <p className="mb-3 font-mono text-[11px] text-ink-500 dark:text-paper-400">
            {calibration.measured ? (
              <>Measured throughput · {formatCalibrationSummary(calibration)}</>
            ) : (
              <>ETA uses default timing · calibrates after {MIN_CALIBRATION_SAMPLES}+ measured generations</>
            )}
          </p>
        )}
        {genLoading ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : generations.length === 0 ? (
          <EmptyState
            icon={<AudioWaveform className="h-10 w-10" aria-hidden />}
            title="Nothing generated yet"
            description="Once a voice profile is ready, open the studio to convert text into speech."
            action={
              <Link href="/studio">
                <Button variant="secondary">Open studio</Button>
              </Link>
            }
          />
        ) : (
          <Card className="divide-y">
            {generations.map((g) => {
              const genEstimate = estimateGenerationProgress({ ...g, calibration });
              return (
              <div key={g.id} className="flex items-center justify-between gap-4 p-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{g.text.length > 90 ? `${g.text.slice(0, 90)}…` : g.text}</p>
                  <p className="mt-0.5 font-mono text-xs text-ink-500 dark:text-paper-400">
                    {g.parentGenerationId && <Badge tone="amber">Edited</Badge>}{' '}
                    {g.voiceProfileName ?? 'Deleted voice'} · {formatDateTime(g.createdAt)} ·{' '}
                    {g.status === 'processing' ? (
                      <span className="inline-flex items-center gap-2">
                        <Spinner className="h-3 w-3" />
                        Synthesizing…
                        <span className="flex w-24 items-center gap-1.5">
                          <Progress
                            value={Math.round(genEstimate.progress * 100)}
                            label="Estimated synthesis progress"
                          />
                          <span className="w-9 shrink-0 text-right">
                            {Math.round(genEstimate.progress * 100)}%
                          </span>
                        </span>
                      </span>
                    ) : (
                      <>
                        {formatDuration(g.durationSeconds)} · {g.outputFormat.toUpperCase()} · {formatBytes(g.sizeBytes)}
                      </>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {g.status === 'complete' && (
                    <a
                      href={`/editor/${g.id}`}
                      className="btn-ghost !px-2.5 !py-1.5 !text-xs"
                      aria-label={`Edit generation ${g.text.slice(0, 24)}`}
                    >
                      <Scissors className="h-4 w-4" aria-hidden />
                      Edit
                    </a>
                  )}
                  <a
                    href={`/api/generations/${g.id}/audio?download=1`}
                    className="btn-ghost !p-2"
                    aria-label={`Download generation ${g.text.slice(0, 24)}`}
                  >
                    <FileAudio className="h-4 w-4" aria-hidden />
                  </a>
                </div>
              </div>
              );
            })}
          </Card>
        )}
      </section>

    </div>
  );
}

function formatDateShort(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
