'use client';

import { useCallback, useEffect, useState } from 'react';
import { AudioWaveform, Download, Play, Scissors, Trash2 } from 'lucide-react';
import { api, ApiClientError, formatBytes, formatDateTime, formatDuration } from '@/lib/client';
import {
  estimateGenerationProgress,
  QUALITY_LABELS,
  type SynthesisCalibration,
  type SynthesisQuality,
} from '@/lib/synthesis-progress';
import { AudioPlayer } from '@/components/audio-player';
import { Badge, Button, Card, EmptyState, Progress, Spinner, statusTone } from '@/components/ui';
import { ConfirmDialog } from '@/components/modal';
import { useToast } from '@/components/toast';
import { DeliveryBadges, hasDeliverySettings } from '@/components/delivery-badges';

interface Generation {
  id: string;
  text: string;
  voiceProfileName: string | null;
  status: string;
  outputFormat: string;
  durationSeconds: number;
  sizeBytes: number;
  language: string;
  speed: number;
  stability: number;
  style: string | null;
  cfgStrength: number | null;
  seed: number | null;
  fixDuration: number | null;
  targetRms: number | null;
  crossFadeDuration: number | null;
  removeSilence: boolean | null;
  swaySamplingCoef: number | null;
  odeMethod: string | null;
  pauseProfile: string | null;
  pitchSemitones: number | null;
  deliveryInstructions: string | null;
  disclosureIncluded: boolean;
  textLength: number;
  providerName: string;
  kind?: string | null;
  quality: SynthesisQuality;
  parentGenerationId: string | null;
  createdAt: string;
}

type QueueMap = Record<string, { state: 'queued' | 'running'; nodeOnline: boolean }>;

const PAGE_SIZE = 20;

function formatEstimateRemaining(seconds: number): string {
  const m = Math.ceil(seconds / 60);
  return m < 1 ? 'a moment' : `${m} min`;
}

export default function HistoryPage() {
  const { toast } = useToast();
  const [items, setItems] = useState<Generation[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  // Measured throughput from the list endpoint, so the ETA for any
  // in-flight local generation is based on real steps-per-second.
  const [calibration, setCalibration] = useState<SynthesisCalibration | undefined>(undefined);
  // Hosted site: in-flight generations still waiting for a generation node.
  const [queue, setQueue] = useState<QueueMap>({});
  const [error, setError] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Generation | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async (reset: boolean) => {
    const url = reset
      ? `/api/generations?limit=${PAGE_SIZE}`
      : `/api/generations?limit=${PAGE_SIZE}&cursor=${cursor ?? ''}`;
    if (!reset && !cursor) return;
    if (reset) setLoading(true);
    else setLoadingMore(true);
    try {
      const res = await api<{ items: Generation[]; nextCursor: string | null; estimate?: SynthesisCalibration; queue?: QueueMap }>(url);
      setItems((prev) => (reset ? res.items : [...prev, ...res.items]));
      if (res.queue) setQueue((prev) => ({ ...prev, ...res.queue }));
      setHasMore(Boolean(res.nextCursor));
      if (res.nextCursor) setCursor(res.nextCursor);
      if (res.estimate) setCalibration(res.estimate);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not load history.');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [cursor]);

  // Silent refresh of the first page — used to live-update `processing` rows
  // without disturbing the paginated list the user is looking at.
  const refreshProcessing = useCallback(async () => {
    try {
      const res = await api<{ items: Generation[]; estimate?: SynthesisCalibration; queue?: QueueMap }>(
        `/api/generations?limit=${PAGE_SIZE}`
      );
      if (res.estimate) setCalibration(res.estimate);
      setQueue(res.queue ?? {});
      setItems((prev) => {
        const byId = new Map(prev.map((g) => [g.id, g]));
        for (const item of res.items) byId.set(item.id, item);
        return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      });
    } catch {
      // Keep the current list on transient failures; the next tick retries.
    }
  }, []);

  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While any generation is still synthesizing, poll silently so the badge
  // flips to complete/failed as soon as the background job settles.
  const hasProcessing = items.some((g) => g.status === 'processing');
  useEffect(() => {
    if (!hasProcessing) return;
    const t = setInterval(() => void refreshProcessing(), 5000);
    return () => clearInterval(t);
  }, [hasProcessing, refreshProcessing]);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api(`/api/generations/${deleteTarget.id}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((g) => g.id !== deleteTarget.id));
      setDeleteTarget(null);
      toast('success', 'Generation deleted.');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not delete the generation.');
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    );
  }

  if (error && items.length === 0) {
    return <EmptyState title="Could not load history" description={error} />;
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Generation history</h1>
        <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
          Every text-to-speech attempt you&apos;ve made, with playback and downloads.
        </p>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<AudioWaveform className="h-10 w-10" aria-hidden />}
          title="No generations yet"
          description="Head to the studio and generate your first piece of AI speech."
          action={
            <a href="/studio" className="btn-primary">
              Open studio
            </a>
          }
        />
      ) : (
        <Card className="divide-y">
          {items.map((g) => {
            const genEstimate = estimateGenerationProgress({ ...g, calibration });
            return (
            <div key={g.id} className="flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium leading-snug">
                    {g.text.length > 160 ? `${g.text.slice(0, 160)}…` : g.text}
                  </p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-ink-500 dark:text-paper-400">
                    <Badge tone={statusTone(g.status)}>{g.status}</Badge>
                    {g.disclosureIncluded && <Badge tone="violet">Audible disclosure</Badge>}
                    {g.parentGenerationId && <Badge tone="amber">Edited</Badge>}
                    {g.kind === 'preview' && <Badge tone="blue">Preview</Badge>}
                    {/* Legacy-engine rows only — historical F5-era generations keep
                         their quality badge for truthful old-record rendering. */}
                    {g.providerName === 'f5tts' && <Badge tone="blue">{QUALITY_LABELS[g.quality]}</Badge>}
                    <span>
                      {g.voiceProfileName ?? 'Deleted voice'} · {formatDateTime(g.createdAt)}
                    </span>
                    {g.status !== 'processing' && (
                      <span>
                        {formatDuration(g.durationSeconds)} · {g.outputFormat.toUpperCase()} · {formatBytes(g.sizeBytes)}
                      </span>
                    )}
                  </p>
                  {(hasDeliverySettings(g) || g.deliveryInstructions) && (
                    <p className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-xs text-ink-500 dark:text-paper-400">
                      <span className="text-[10px] uppercase tracking-[0.12em] text-ink-400 dark:text-paper-500">Delivery</span>
                      {g.deliveryInstructions && (
                        <span className="italic text-ink-400 dark:text-paper-500" title={g.deliveryInstructions}>
                          “{g.deliveryInstructions.length > 80 ? `${g.deliveryInstructions.slice(0, 80)}…` : g.deliveryInstructions}”
                        </span>
                      )}
                      <DeliveryBadges g={g} />
                      {!hasDeliverySettings(g) && (
                        <span className="text-ink-400 dark:text-paper-500">no settings mapped</span>
                      )}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 gap-1">
                  {g.status === 'processing' && queue[g.id]?.state === 'queued' ? (
                    <span className="inline-flex flex-col items-end gap-1">
                      <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                        <Spinner className="h-3.5 w-3.5" />
                        Waiting for the generation server
                      </span>
                      {!queue[g.id].nodeOnline && (
                        <span className="max-w-[16rem] text-right text-[10px] text-ink-500 dark:text-paper-400">
                          No generation server is online — starts when one connects, or is cancelled and refunded after 15 minutes.
                        </span>
                      )}
                    </span>
                  ) : g.status === 'processing' ? (
                    <span className="inline-flex flex-col items-end gap-1">
                      <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-signal-700 dark:text-signal-300">
                        <Spinner className="h-3.5 w-3.5" />
                        Synthesizing…
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="flex w-28 items-center gap-1.5">
                          <Progress
                            value={Math.round(genEstimate.progress * 100)}
                            label="Estimated synthesis progress"
                          />
                          <span className="w-9 shrink-0 text-right font-mono text-[10px] text-ink-500 dark:text-paper-400">
                            {Math.round(genEstimate.progress * 100)}%
                          </span>
                        </span>
                        {genEstimate.etaSeconds > 0 && (
                          <span className="font-mono text-[10px] text-ink-500 dark:text-paper-400">
                            · about {formatEstimateRemaining(genEstimate.etaSeconds)} left
                            {genEstimate.calibrated && ' · measured'}
                          </span>
                        )}
                      </span>
                    </span>
                  ) : (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => setPlayingId((p) => (p === g.id ? null : g.id))}>
                        <Play className="h-4 w-4" aria-hidden />
                        {playingId === g.id ? 'Hide' : 'Play'}
                      </Button>
                      <a href={`/editor/${g.id}`} className="btn-ghost !px-2.5 !py-1.5 !text-xs">
                        <Scissors className="h-4 w-4" aria-hidden />
                        Edit
                      </a>
                      <a
                        href={`/api/generations/${g.id}/audio?download=1`}
                        className="btn-ghost !p-2"
                        aria-label="Download audio"
                      >
                        <Download className="h-4 w-4" aria-hidden />
                      </a>
                    </>
                  )}
                  <Button variant="ghost" size="sm" aria-label="Delete generation" onClick={() => setDeleteTarget(g)}>
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
              </div>
              {playingId === g.id && (
                <AudioPlayer
                  src={`/api/generations/${g.id}/audio`}
                  downloadUrl={`/api/generations/${g.id}/audio?download=1`}
                  duration={g.durationSeconds}
                  label={`Generation from ${formatDateTime(g.createdAt)}`}
                />
              )}
            </div>
            );
          })}
        </Card>
      )}

      {hasMore && (
        <div className="flex justify-center">
          <Button variant="secondary" onClick={() => void load(false)} loading={loadingMore}>
            Load more
          </Button>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        loading={deleting}
        title="Delete this generation?"
        description="The audio file is permanently removed from storage. This cannot be undone."
      />
    </div>
  );
}
