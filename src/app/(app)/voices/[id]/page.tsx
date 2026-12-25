'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  AudioWaveform,
  FileAudio,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { DELIVERY_STYLE_LABELS, type DeliveryStyle } from '@/lib/delivery';
import { api, ApiClientError, formatBytes, formatDate, formatDateTime, formatDuration, useApi } from '@/lib/client';
import { AudioPlayer } from '@/components/audio-player';
import { Badge, Button, Card, EmptyState, FullPageLoader, Input, providerErrorHint, statusTone, Textarea } from '@/components/ui';
import { ConfirmDialog } from '@/components/modal';
import { useToast } from '@/components/toast';

interface ProfileDetail {
  id: string;
  name: string;
  speakerName: string;
  description: string | null;
  language: string;
  status: string;
  providerName: string;
  providerStatus: string | null;
  providerError: string | null;
  sampleCount: number;
  consentConfirmedAt: string | null;
  authorizationType: string | null;
  createdAt: string;
  updatedAt: string;
  samples: Array<{
    id: string;
    originalFilename: string;
    format: string;
    durationSeconds: number;
    sizeBytes: number;
    createdAt: string;
    /** ready | pending (hosted: being checked) | rejected (hosted: failed the check). */
    status: string;
    qualityWarnings: string | null;
    meanVolumeDb: number | null;
    maxVolumeDb: number | null;
  }>;
  consent: {
    speakerName: string;
    authorizationType: string;
    declaration: string;
    consentedAt: string;
  } | null;
}

export default function VoiceDetailPage() {
  const params = useParams();
  const id = typeof params?.id === 'string' ? params.id : '';
  const router = useRouter();
  const { toast } = useToast();
  const { data, loading, refresh } = useApi<{ profile: ProfileDetail }>(id ? `/api/voices/${id}` : null);

  // Hosted site: refresh while a generation node is checking a sample.
  const checking = data?.profile.samples.some((s) => s.status === 'pending') ?? false;
  useEffect(() => {
    if (!checking) return;
    const timer = setInterval(refresh, 5_000);
    return () => clearInterval(timer);
  }, [checking, refresh]);

  const [refreshing, setRefreshing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletingSampleId, setDeletingSampleId] = useState<string | null>(null);

  // Adding/replacing a sample (re-clones the provider voice automatically).
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const uploadSample = async (file: File) => {
    if (!file || !profile) return;
    setUploadError(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await api<{ sample: { id: string; status: string }; quality?: { warnings?: string[] } | null }>(
        `/api/voices/${profile.id}/samples`,
        { method: 'POST', form }
      );
      const warnings = res.quality?.warnings ?? [];
      if (res.sample.status === 'pending') {
        // Hosted site: the sample is checked by a generation node first.
        toast('info', 'Sample uploaded — checking it now. This page updates when the check is done.');
      } else if (warnings.length > 0) {
        toast('info', `Sample added, but ${warnings.length} quality warning${warnings.length === 1 ? '' : 's'} — see below.`);
      } else {
        toast('success', 'Sample added — the voice is re-cloning.');
      }
      refresh();
    } catch (err) {
      setUploadError(err instanceof ApiClientError ? err.message : 'Could not upload the sample.');
    } finally {
      setUploading(false);
      if (uploadRef.current) uploadRef.current.value = '';
    }
  };

  // Delivery-style library (legacy F5-TTS profiles only — historical
  // compatibility). The hook runs whenever an id
  // is present — the styles route returns empty for other providers and the section
  // below only renders for legacy F5 profiles — so hook order stays stable across the loading
  // early-return below.
  const { data: stylesData, refresh: refreshStyles } = useApi<{ styles: { name: string; refText: string }[] }>(
    id ? `/api/voices/${id}/styles` : null
  );
  const styles = stylesData?.styles ?? [];
  const [addingStyle, setAddingStyle] = useState(false);
  const [newStyleName, setNewStyleName] = useState('');
  const [newStyleTranscript, setNewStyleTranscript] = useState('');
  const [newStyleFile, setNewStyleFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [renamingStyle, setRenamingStyle] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [busyStyle, setBusyStyle] = useState<string | null>(null);

  // Deep-links from the studio ("add style references…") land on this page
  // with #delivery-styles; scroll the section into view once it renders.
  useEffect(() => {
    if (window.location.hash !== '#delivery-styles' || loading) return;
    const raf = requestAnimationFrame(() => {
      document.getElementById('delivery-styles')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(raf);
  }, [loading]);

  if (loading) return <FullPageLoader label="Loading voice profile…" />;
  const profile = data?.profile;
  if (!profile) return <EmptyState title="Voice profile not found" />;
  // Legacy-engine profiles only (historical compatibility).
  const isF5 = profile.providerName === 'f5tts';

  const refreshStatus = async () => {
    setRefreshing(true);
    try {
      await api(`/api/voices/${profile.id}/status`, { method: 'POST' });
      refresh();
      toast('success', 'Provider status refreshed.');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not refresh status.');
    } finally {
      setRefreshing(false);
    }
  };

  const deleteProfile = async () => {
    setDeleting(true);
    try {
      await api(`/api/voices/${profile.id}`, { method: 'DELETE' });
      toast('success', 'Voice profile deleted. Provider-side voice data and audio files were removed.');
      router.push('/voices');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not delete the profile.');
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const deleteSample = async (sampleId: string) => {
    setDeletingSampleId(sampleId);
    try {
      await api(`/api/voices/${profile.id}/samples/${sampleId}`, { method: 'DELETE' });
      refresh();
      toast('success', 'Sample deleted.');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not delete the sample.');
    } finally {
      setDeletingSampleId(null);
    }
  };

  const addStyle = async () => {
    if (!newStyleName.trim() || !newStyleFile) return;
    setAddingStyle(true);
    try {
      const form = new FormData();
      form.append('style', newStyleName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''));
      form.append('file', newStyleFile);
      if (newStyleTranscript.trim()) form.append('transcript', newStyleTranscript.trim());
      await api(`/api/voices/${profile.id}/styles`, { method: 'POST', form });
      setNewStyleName('');
      setNewStyleTranscript('');
      setNewStyleFile(null);
      if (fileRef.current) fileRef.current.value = '';
      refreshStyles();
      toast('success', 'Style reference added. Missing transcripts are transcribed automatically.');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not add the style.');
    } finally {
      setAddingStyle(false);
    }
  };

  const renameStyle = async (styleName: string) => {
    if (!renameValue.trim() || renameValue.trim() === styleName) {
      setRenamingStyle(null);
      return;
    }
    setBusyStyle(styleName);
    try {
      await api(`/api/voices/${profile.id}/styles/${styleName}`, {
        method: 'PATCH',
        body: { name: renameValue.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') },
      });
      refreshStyles();
      setRenamingStyle(null);
      toast('success', 'Style renamed.');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not rename the style.');
    } finally {
      setBusyStyle(null);
    }
  };

  const deleteStyle = async (styleName: string) => {
    setBusyStyle(styleName);
    try {
      await api(`/api/voices/${profile.id}/styles/${styleName}`, { method: 'DELETE' });
      refreshStyles();
      toast('success', 'Style deleted. The voice default is untouched.');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not delete the style.');
    } finally {
      setBusyStyle(null);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">{profile.name}</h1>
            <Badge tone={statusTone(profile.status)}>{profile.status}</Badge>
            {profile.consentConfirmedAt ? <Badge tone="green">Consented</Badge> : <Badge tone="red">No consent</Badge>}
          </div>
          <p className="mt-1 font-mono text-xs text-ink-500 dark:text-paper-400">
            Speaker: {profile.speakerName} · Created {formatDate(profile.createdAt)}
          </p>
        </div>
        <div className="flex gap-2">
          {profile.status === 'ready' && profile.consentConfirmedAt && (
            <Link href={`/studio?voice=${profile.id}`}>
              <Button>
                <AudioWaveform className="h-4 w-4" aria-hidden />
                Generate speech
              </Button>
            </Link>
          )}
          <Button variant="danger" onClick={() => setConfirmDelete(true)}>
            <Trash2 className="h-4 w-4" aria-hidden />
            Delete profile
          </Button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Profile info */}
        <Card className="flex flex-col gap-4 p-6">
          <h2 className="font-display font-semibold tracking-tight">Profile information</h2>
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Language</dt>
              <dd className="mt-0.5 font-medium">{profile.language}</dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Samples</dt>
              <dd className="mt-0.5 font-medium">{profile.sampleCount}</dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Provider</dt>
              <dd className="mt-0.5 font-medium">{profile.providerName}</dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Provider status</dt>
              <dd className="mt-0.5 flex items-center gap-2">
                <Badge tone={statusTone(profile.providerStatus ?? 'pending')}>{profile.providerStatus ?? '—'}</Badge>
                <Button variant="ghost" size="sm" onClick={refreshStatus} loading={refreshing} aria-label="Refresh provider status">
                  <RefreshCw className="h-4 w-4" aria-hidden />
                </Button>
              </dd>
            </div>
          </dl>
          {profile.description && (
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">Description</dt>
              <p className="mt-1 text-sm text-ink-600 dark:text-paper-300">{profile.description}</p>
            </div>
          )}
          {profile.providerError && (
            <div role="alert" className="flex flex-col gap-1 rounded-lg bg-rec-50 px-3 py-2 text-xs text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
              <p>
                <span className="font-semibold">Provider error:</span> {profile.providerError}
              </p>
              <p className="text-rec-600/90 dark:text-rec-300/80">{providerErrorHint(profile.providerName)}</p>
            </div>
          )}
        </Card>

        {/* Consent */}
        <Card className="flex flex-col gap-4 p-6">
          <h2 className="font-display flex items-center gap-2 font-semibold tracking-tight">
            <ShieldCheck className="h-5 w-5 text-meter-500" aria-hidden />
            Consent record
          </h2>
          {profile.consent ? (
            <>
              <div className="flex flex-wrap gap-2">
                <Badge tone="green">Consent confirmed</Badge>
                <Badge tone="blue">{profile.consent.authorizationType}</Badge>
                <Badge tone="gray">Consented {formatDateTime(profile.consent.consentedAt)}</Badge>
              </div>
              <p className="text-sm text-ink-600 dark:text-paper-300">{profile.consent.declaration}</p>
              <p className="text-xs text-ink-500 dark:text-paper-400">
                Speaker declared: {profile.consent.speakerName}
              </p>
            </>
          ) : (
            <p className="text-sm text-signal-700 dark:text-signal-300">
              No consent record yet. A consent declaration is required before this voice can generate speech.
            </p>
          )}
        </Card>
      </div>

      {/* Samples */}
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">
            Voice samples ({profile.samples.length})
          </h2>
          <label className="btn-secondary !cursor-pointer !py-1.5">
            <Plus className="h-4 w-4" aria-hidden />
            {uploading ? 'Uploading…' : 'Add / replace sample'}
            <input
              type="file"
              accept="audio/*,.wav,.mp3,.m4a,.webm"
              ref={uploadRef}
              disabled={uploading}
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void uploadSample(file);
              }}
            />
          </label>
        </div>
        {uploadError && (
          <p role="alert" className="mb-3 rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
            {uploadError}
          </p>
        )}
        {profile.samples.some((s) => s.status !== 'rejected' && (s.qualityWarnings ?? '').length > 2) && (
          <p className="mb-3 rounded-lg border border-amber-400/40 bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
            Some samples were flagged at upload (short, quiet, or clipping). The clone was built from this audio — replace
            the flagged samples above and the voice re-clones automatically on the next upload.
          </p>
        )}
        {profile.samples.length === 0 ? (
          <EmptyState
            icon={<FileAudio className="h-10 w-10" aria-hidden />}
            title="No samples yet"
            description="Upload or record voice samples to let the provider build a voice model."
            action={
              <Link href="/voices/new" className="btn-secondary">
                Back to wizard
              </Link>
            }
          />
        ) : (
          <div className="flex flex-col gap-3">
            {profile.samples.map((s) => {
              const warnings = (() => {
                try {
                  const parsed = s.qualityWarnings ? (JSON.parse(s.qualityWarnings) as string[]) : [];
                  return Array.isArray(parsed) ? parsed : [];
                } catch {
                  return [];
                }
              })();
              return (
                <Card key={s.id} className="flex flex-col gap-3 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-sm font-medium">
                        <span className="truncate">{s.originalFilename}</span>
                        {s.status === 'pending' && <Badge tone="amber">Checking…</Badge>}
                        {s.status === 'rejected' && <Badge tone="red">Rejected</Badge>}
                      </p>
                      <p className="text-xs text-ink-500 dark:text-paper-400">
                        {s.format.toUpperCase()} · {formatDuration(s.durationSeconds)} · {formatBytes(s.sizeBytes)} ·{' '}
                        {formatDateTime(s.createdAt)}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Delete sample ${s.originalFilename}`}
                      loading={deletingSampleId === s.id}
                      onClick={() => deleteSample(s.id)}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  </div>
                  {s.status === 'rejected' && (
                    <div role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-xs text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
                      {warnings[0] ?? 'This sample did not pass the audio check.'} Delete it and upload another recording.
                    </div>
                  )}
                  {s.status !== 'rejected' && warnings.length > 0 && (
                    <div className="rounded-lg border border-amber-400/40 bg-amber-50 px-3 py-2 dark:bg-amber-900/20">
                      <ul className="space-y-0.5">
                        {warnings.map((w, i) => (
                          <li key={i} className="text-xs text-amber-700 dark:text-amber-300">
                            ⚠ {w}
                          </li>
                        ))}
                      </ul>
                      <p className="mt-1 text-xs text-amber-700/80 dark:text-amber-300/80">
                        Delete this sample and upload a better recording (Add / replace sample above) — the clone is
                        rebuilt from the remaining samples on the next upload.
                      </p>
                    </div>
                  )}
                  {s.status !== 'rejected' && s.status !== 'pending' && (
                    <AudioPlayer
                      src={`/api/voices/${profile.id}/samples/${s.id}/audio`}
                      label={s.originalFilename}
                    />
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* Delivery styles — legacy F5-TTS profiles only (historical compatibility) */}
      {isF5 && (
        <section id="delivery-styles">
          <h2 className="font-display mb-3 text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">
            Delivery styles ({styles.length})
          </h2>
          <p className="mb-3 text-sm text-ink-500 dark:text-paper-400">
            Each style is an alternative reference recording for this same voice — the only reliable way to change its
            delivery (professional, calm, energetic, …). This voice was created with a legacy engine that inherits
            speaking style from the reference audio and has
            no free-form style channel, so these recordings are what a &quot;Delivery Style&quot; selection actually switches
            between. A requested style that doesn&apos;t exist falls back to the voice&apos;s default reference.
          </p>

          {styles.length === 0 ? (
            <EmptyState
              icon={<FileAudio className="h-10 w-10" aria-hidden />}
              title="No delivery styles yet"
              description="Add reference recordings for the deliveries you want (e.g. Professional, Calm, Energetic) and pick them from the studio's Delivery Style selector."
            />
          ) : (
            <div className="flex flex-col gap-3">
              {styles.map((s) => (
                <Card key={s.name} className="flex flex-col gap-3 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{DELIVERY_STYLE_LABELS[s.name as DeliveryStyle] ?? s.name}</p>
                      {renamingStyle === s.name ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <Input
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            className="w-40"
                            aria-label={`Rename ${s.name} style`}
                          />
                          <Button size="sm" onClick={() => renameStyle(s.name)} loading={busyStyle === s.name}>
                            Save
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => setRenamingStyle(null)}>
                            Cancel
                          </Button>
                        </div>
                      ) : (
                        <p className="text-xs text-ink-500 dark:text-paper-400">
                          {s.refText ? `Transcript: ${s.refText}` : 'No transcript — the model re-transcribes at synthesis time.'}
                        </p>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Rename ${s.name} style`}
                        onClick={() => {
                          setRenamingStyle(s.name);
                          setRenameValue(s.name);
                        }}
                      >
                        <Pencil className="h-4 w-4" aria-hidden />
                        Rename
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        aria-label={`Delete ${s.name} style`}
                        loading={busyStyle === s.name}
                        onClick={() => deleteStyle(s.name)}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                        Delete
                      </Button>
                    </div>
                  </div>
                  <AudioPlayer
                    src={`/api/voices/${profile.id}/styles/${s.name}/audio`}
                    label={`${s.name} style reference`}
                  />
                </Card>
              ))}
            </div>
          )}

          <Card className="mt-3 flex flex-col gap-3 p-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Plus className="h-4 w-4 text-signal-500" aria-hidden />
              Add a delivery style
            </h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                type="text"
                placeholder="Style name (e.g. professional)"
                value={newStyleName}
                onChange={(e) => setNewStyleName(e.target.value)}
              />
              {/* Native input (the Input component doesn't forward refs) */}
              <input
                type="file"
                accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg,.flac"
                ref={fileRef}
                onChange={(e) => setNewStyleFile(e.target.files?.[0] ?? null)}
                className="input"
              />
            </div>
            <Textarea
              placeholder="Transcript of the reference (optional — auto-transcribed with Whisper when blank)"
              value={newStyleTranscript}
              onChange={(e) => setNewStyleTranscript(e.target.value)}
              className="min-h-16"
              maxLength={2000}
            />
            <div>
              <Button onClick={addStyle} loading={addingStyle} disabled={!newStyleName.trim() || !newStyleFile}>
                <Plus className="h-4 w-4" aria-hidden />
                Add style
              </Button>
            </div>
          </Card>
        </section>
      )}

      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={deleteProfile}
        loading={deleting}
        title="Delete voice profile?"
        description={
          <>
            This permanently removes the voice from the provider, deletes all stored sample and generation audio, and
            removes the consent record. This cannot be undone.
          </>
        }
      />
    </div>
  );
}
