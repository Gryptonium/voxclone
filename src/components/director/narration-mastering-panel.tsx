'use client';

import { useState, useCallback } from 'react';
import { Music, Play, Download, BarChart3, Sparkles, AlertCircle, Check } from 'lucide-react';
import { Button, Card, Field, Select } from '@/components/ui';
import { cn } from '@/components/ui';
import { AudioPlayer } from '@/components/audio-player';
import { api, ApiClientError, formatDuration } from '@/lib/client';
import { asDenial, type DenialInfo } from '@/lib/display';
import { DenialCard } from '@/components/denial-card';

interface NarrationMasteringPanelProps {
  jobId: string;
  rawAudioUrl: string;
}

interface MasteringResult {
  masteredKey: string;
  masteredUrl: string;
  rawKey: string;
  rawUrl: string;
  report: {
    durationSeconds: number;
    sampleRate: number;
    channels: number;
    integratedLoudness: number | null;
    truePeak: number | null;
    outputFormat: string;
    fileSizeBytes: number;
    processingChain: string[];
  };
  processingTimeMs: number;
}

const PRESETS = [
  { id: 'udemy', name: 'Udemy Course', icon: '🎓', desc: 'Clear instructional speech' },
  { id: 'youtube', name: 'YouTube Voice', icon: '📺', desc: 'Stronger presentation' },
  { id: 'podcast', name: 'Podcast', icon: '🎙️', desc: 'Balanced spoken-word' },
  { id: 'clean-wav', name: 'Clean WAV Master', icon: '💎', desc: 'Minimal processing' },
  { id: 'custom', name: 'Custom', icon: '⚙️', desc: 'Configure manually' },
] as const;

const EQ_PROFILES = [
  { id: 'natural', name: 'Natural' },
  { id: 'warm', name: 'Warm' },
  { id: 'clear', name: 'Clear' },
  { id: 'broadcast', name: 'Broadcast' },
] as const;

const DYNAMICS_PRESETS = [
  { id: 'natural', name: 'Natural' },
  { id: 'course', name: 'Course' },
  { id: 'broadcast', name: 'Broadcast' },
] as const;

const DEESSING_LEVELS = [
  { id: 'off', name: 'Off' },
  { id: 'light', name: 'Light' },
  { id: 'medium', name: 'Medium' },
] as const;

export function NarrationMasteringPanel({ jobId, rawAudioUrl }: NarrationMasteringPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [preset, setPreset] = useState<string>('udemy');
  const [eq, setEq] = useState<string>('clear');
  const [dynamics, setDynamics] = useState<string>('course');
  const [deEssing, setDeEssing] = useState<string>('light');
  const [pauseCleanup, setPauseCleanup] = useState(true);
  const [outputFormat, setOutputFormat] = useState<'wav' | 'mp3'>('wav');
  const [isProcessing, setIsProcessing] = useState(false);
  const [result, setResult] = useState<MasteringResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // M19: structured enforcement denial for mastering entitlements.
  const [denial, setDenial] = useState<DenialInfo | null>(null);

  const handleApplyMastering = useCallback(async () => {
    if (!jobId) return;
    setIsProcessing(true);
    setError(null);
    setResult(null);

    try {
      const res = await api<MasteringResult>('/api/director/master', {
        method: 'POST',
        body: {
          jobId,
          preset,
          eq,
          dynamics,
          deEssing,
          pauseCleanup,
          outputFormat,
        },
      });
      setResult(res);
    } catch (err) {
      // M19: mastering entitlement denials (e.g. advanced preset → Pro) render
      // with plan context instead of a bare failure line.
      const denial = asDenial(err);
      if (denial) setDenial(denial);
      setError(err instanceof ApiClientError ? err.message : 'Mastering failed.');
    } finally {
      setIsProcessing(false);
    }
  }, [jobId, preset, eq, dynamics, deEssing, pauseCleanup, outputFormat]);

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <Card className="p-4">
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center justify-between text-left"
      >
        <div className="flex items-center gap-2">
          <Music className="h-5 w-5 text-signal-500" aria-hidden />
          <div>
            <h2 className="font-display text-base font-semibold">NARRATION FINISHING</h2>
            <p className="text-xs text-ink-500 dark:text-paper-400">
              Professional mastering for production-ready audio
            </p>
          </div>
        </div>
        <span className="text-xs text-ink-400 dark:text-paper-500">
          {expanded ? '▲' : '▼'}
        </span>
      </button>

      {expanded && (
        <div className="mt-4 flex flex-col gap-4 border-t border-ink-100 pt-4 dark:border-ink-800">
          {/* Preset Selection */}
          <Field label="Mastering Preset" htmlFor="mastering-preset">
            <Select
              id="mastering-preset"
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
            >
              {PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.icon} {p.name} — {p.desc}
                </option>
              ))}
            </Select>
          </Field>

          {/* Advanced Controls (Custom preset or always visible) */}
          {preset === 'custom' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="EQ Profile" htmlFor="mastering-eq">
                <Select id="mastering-eq" value={eq} onChange={(e) => setEq(e.target.value)}>
                  {EQ_PROFILES.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </Select>
              </Field>

              <Field label="Dynamics" htmlFor="mastering-dynamics">
                <Select id="mastering-dynamics" value={dynamics} onChange={(e) => setDynamics(e.target.value)}>
                  {DYNAMICS_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </Select>
              </Field>

              <Field label="De-essing" htmlFor="mastering-deessing">
                <Select id="mastering-deessing" value={deEssing} onChange={(e) => setDeEssing(e.target.value)}>
                  {DEESSING_LEVELS.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </Select>
              </Field>

              <Field label="Pause Cleanup" htmlFor="mastering-pause">
                <Select id="mastering-pause" value={pauseCleanup ? 'on' : 'off'} onChange={(e) => setPauseCleanup(e.target.value === 'on')}>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </Select>
              </Field>
            </div>
          )}

          {/* Output Format */}
          <Field label="Output Format" htmlFor="mastering-format">
            <Select id="mastering-format" value={outputFormat} onChange={(e) => setOutputFormat(e.target.value as 'wav' | 'mp3')}>
              <option value="wav">WAV (uncompressed)</option>
              <option value="mp3">MP3 (192 kbps)</option>
            </Select>
          </Field>

          {/* Error */}
          {denial && <DenialCard denial={denial} className="mb-3" />}
          {error && (
            <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
              <AlertCircle className="mr-1 inline h-3.5 w-3.5" aria-hidden />
              {error}
            </p>
          )}

          {/* Actions */}
          <div className="flex gap-2">
            <Button
              onClick={handleApplyMastering}
              disabled={isProcessing || !jobId}
              loading={isProcessing}
            >
              <Sparkles className="h-4 w-4" aria-hidden />
              {result ? 'Re-Apply Mastering' : 'Apply Mastering'}
            </Button>
          </div>

          {/* Results: A/B Preview + Technical Report */}
          {result && (
            <div className="flex flex-col gap-4 border-t border-ink-100 pt-4 dark:border-ink-800">
              {/* A/B Preview (Phase 13) */}
              <div>
                <h3 className="mb-3 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                  A/B Preview
                </h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  {/* Original */}
                  <div className="rounded-lg border border-ink-200 p-3 dark:border-ink-700">
                    <p className="mb-2 text-xs font-medium text-ink-500 dark:text-paper-400">
                      📁 Original (Raw)
                    </p>
                    <AudioPlayer
                      src={rawAudioUrl}
                      label="Original narration"
                    />
                  </div>

                  {/* Mastered */}
                  <div className="rounded-lg border border-signal-300 p-3 dark:border-signal-600">
                    <p className="mb-2 text-xs font-medium text-signal-600 dark:text-signal-400">
                      ✨ Mastered
                    </p>
                    <AudioPlayer
                      src={result.masteredUrl}
                      downloadUrl={`${result.masteredUrl}&download=1`}
                      label="Mastered narration"
                    />
                  </div>
                </div>
              </div>

              {/* Technical Report (Phase 14) */}
              <div>
                <h3 className="mb-3 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                  <BarChart3 className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                  Technical Report
                </h3>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
                  <div>
                    <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                      Duration
                    </dt>
                    <dd className="mt-0.5 font-medium">
                      {formatDuration(result.report.durationSeconds)}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                      Sample Rate
                    </dt>
                    <dd className="mt-0.5 font-medium">
                      {result.report.sampleRate ? `${result.report.sampleRate} Hz` : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                      Channels
                    </dt>
                    <dd className="mt-0.5 font-medium">
                      {result.report.channels === 1 ? 'Mono' : result.report.channels === 2 ? 'Stereo' : `${result.report.channels}`}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                      Output Format
                    </dt>
                    <dd className="mt-0.5 font-medium uppercase">
                      {result.report.outputFormat}
                    </dd>
                  </div>
                  {result.report.integratedLoudness !== null && (
                    <div>
                      <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                        Integrated Loudness
                      </dt>
                      <dd className="mt-0.5 font-medium">
                        {result.report.integratedLoudness.toFixed(1)} LUFS
                      </dd>
                    </div>
                  )}
                  {result.report.truePeak !== null && (
                    <div>
                      <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                        True Peak
                      </dt>
                      <dd className="mt-0.5 font-medium">
                        {result.report.truePeak.toFixed(1)} dBTP
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                      File Size
                    </dt>
                    <dd className="mt-0.5 font-medium">
                      {formatBytes(result.report.fileSizeBytes)}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                      Processing Time
                    </dt>
                    <dd className="mt-0.5 font-medium">
                      {(result.processingTimeMs / 1000).toFixed(1)}s
                    </dd>
                  </div>
                </dl>

                {/* Processing Chain */}
                {result.report.processingChain.length > 0 && (
                  <div className="mt-3 border-t border-ink-100 pt-3 dark:border-ink-800">
                    <p className="mb-1 text-xs font-medium text-ink-500 dark:text-paper-400">
                      Processing Chain
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {result.report.processingChain.map((step, i) => (
                        <span
                          key={i}
                          className="inline-flex items-center gap-1 rounded-md bg-signal-500/10 px-2 py-0.5 text-xs text-signal-700 dark:text-signal-300"
                        >
                          <Check className="h-3 w-3" aria-hidden />
                          {step}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Download */}
                <div className="mt-3 flex flex-wrap gap-2">
                  <a
                    href={`${result.masteredUrl}&download=1`}
                    className="btn-secondary !py-1.5 !text-xs"
                  >
                    <Download className="h-4 w-4" aria-hidden />
                    Download Mastered {result.report.outputFormat.toUpperCase()}
                  </a>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
