'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { AlertTriangle, AudioWaveform, ChevronDown, Scissors, Sparkles, Zap } from 'lucide-react';
import { Waveform } from '@/components/waveform';
import { api, ApiClientError, formatDuration, useApi } from '@/lib/client';
import { asDenial, type DenialInfo } from '@/lib/display';
import { DenialCard } from '@/components/denial-card';
import {
  estimateSynthesisProgress,
  formatCalibrationSummary,
  NFE_BY_QUALITY,
  type SynthesisCalibration,
  type SynthesisQuality,
} from '@/lib/synthesis-progress';
import {
  DELIVERY_STYLE_LABELS,
  PAUSE_PROFILE_LABELS,
  mentionsPronunciation,
  resolveDeliveryInstructions,
  resolveDeliveryInstructionsForEngine,
  type DeliveryStyle,
  type PauseProfile,
  type ResolvedDelivery,
} from '@/lib/delivery';
import { AudioPlayer } from '@/components/audio-player';
import { Badge, Button, Card, EmptyState, Field, Input, Progress, Select, Textarea, Tooltip } from '@/components/ui';
import { findTrickyWords } from '@/lib/tricky-words';
import { useToast } from '@/components/toast';
import { DirectorPanel } from '@/components/director';
import type { EngineFormControls } from '@/lib/providers/capabilities';

interface ConfigData {
  config: {
    provider: string;
    providerDisplayName: string;
    engines: Array<{ id: string; displayName: string; available: boolean; tagline?: string; category?: string }>;
    languages: Array<{ code: string; label: string }>;
    limits: {
      minTextLength: number;
      maxTextLength: number;
    };
    disclosureText: string;
    audibleDisclosureDefault: boolean;
  };
}

interface EngineStatus {
  id: string;
  displayName: string;
  tagline: string;
  category: string;
  ok: boolean;
  detail: string | null;
  controls?: EngineFormControls;
}

interface Profile {
  id: string;
  name: string;
  status: string;
  consentConfirmedAt: string | null;
}

function formatEstimateRemaining(seconds: number): string {
  const m = Math.ceil(seconds / 60);
  return m < 1 ? 'a moment' : `${m} min`;
}

export default function StudioClient() {
  const searchParams = useSearchParams();
  const { toast } = useToast();

  const { data: configData } = useApi<ConfigData>('/api/config');
  const { data: voicesData, loading: voicesLoading } = useApi<{ profiles: Profile[] }>('/api/voices');
  // Per-engine liveness — the engine selector shows which engines are online.
  const { data: enginesData } = useApi<{ engines: EngineStatus[] }>('/api/provider/engines');

  // Per-engine liveness of the local voice server. Only polled
  // for local providers — hosted/mock have no server to probe. Polled so the
  // badge recovers automatically when the server comes back up.
  const [health, setHealth] = useState<{
    ok: boolean;
    local: boolean;
    provider: string;
    displayName: string;
  } | null>(null);

  // NOTE: health check effect is defined after isLocalProvider is computed below.

  const voices = useMemo(
    () => (voicesData?.profiles ?? []).filter((p) => p.status === 'ready' && p.consentConfirmedAt),
    [voicesData]
  );

  const [voiceId, setVoiceId] = useState('');
  const [text, setText] = useState('');
  const [language, setLanguage] = useState('en-US');
  const [speed, setSpeed] = useState(1);
  const [stability, setStability] = useState(0.5);
  const [quality, setQuality] = useState<SynthesisQuality>('fast');
  const [outputFormat, setOutputFormat] = useState<'wav' | 'mp3'>('wav');
  const [disclosure, setDisclosure] = useState<boolean | null>(null);
  // Which generation mode is running (null = idle). Distinguishes the
  // button labels and keeps preview/final progress separate.
  const [generating, setGenerating] = useState<null | 'preview' | 'final'>(null);
  // Hosted site: whether the in-flight job is still waiting for a generation node.
  const [queueInfo, setQueueInfo] = useState<{ state: 'queued' | 'running'; nodeOnline: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // M19: the last structured enforcement denial, rendered by DenialCard.
  const [denial, setDenial] = useState<DenialInfo | null>(null);

  // --- Delivery controls ---
  const [style, setStyle] = useState(''); // '' = voice default
  const [deliveryInstructions, setDeliveryInstructions] = useState('');
  const [resolved, setResolved] = useState<ResolvedDelivery | null>(null);
  const [resolving, setResolving] = useState(false);
  // Advanced native controls (strings so an empty field means "use default").
  const [cfgStrength, setCfgStrength] = useState('');
  const [seed, setSeed] = useState('');
  const [fixDuration, setFixDuration] = useState('');
  const [targetRms, setTargetRms] = useState('');
  const [crossFadeDuration, setCrossFadeDuration] = useState('');
  const [removeSilence, setRemoveSilence] = useState(false);
  const [pauseProfile, setPauseProfile] = useState<PauseProfile>('none');
  const [pitchSemitones, setPitchSemitones] = useState(0);

  // --- Derived state ---
  // Engine selection: Pocket TTS is the sole voice engine (v1.2.0). The
  // persisted localStorage value is honored only when it matches a listed
  // engine; legacy 'chatterbox'/'obi' entries fall back to pocket because
  // those engines are no longer listed or selectable.
  const engines = configData?.config.engines ?? [];
  const [activeEngine, setActiveEngine] = useState<string>('pocket');
  useEffect(() => {
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem('voxclone.engine') : null;
    if (saved && engines.some((e) => e.id === saved && e.available)) setActiveEngine(saved);
  }, [engines]);
  const selectEngine = (id: string) => {
    setActiveEngine(id);
    try {
      window.localStorage.setItem('voxclone.engine', id);
    } catch {
      /* private mode — selection still applies for this session */
    }
  };
  const engineStatus = enginesData?.engines.find((e) => e.id === activeEngine) ?? null;
  // Pocket health is tracked separately from the selected engine's health:
  // Generate Preview depends on Pocket regardless of what VOICE ENGINE says.
  const engineStatusPocket = enginesData?.engines.find((e) => e.id === 'pocket') ?? null;
  const isLocalProvider = activeEngine === 'pocket';
  // Capability-driven form visibility: controls the selected engine cannot
  // honor are hidden (never shown as if functional). Before engines load —
  // and for any engine without a map — fall back to the full form.
  const controls = engineStatus?.controls;
  const show = (c: keyof EngineFormControls) => controls ? controls[c] : true;

  // Health check: poll the local voice server to show online/offline status.
  useEffect(() => {
    if (!isLocalProvider) {
      setHealth(null);
      return;
    }
    let cancelled = false;
    const check = async () => {
      try {
        const res = await api<{ ok: boolean; local: boolean; provider: string; displayName: string }>(
          '/api/provider/health'
        );
        if (!cancelled) setHealth(res);
      } catch {
        // App API unreachable — leave the last known state; the next tick retries.
      }
    };
    void check();
    const t = setInterval(check, 20_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [isLocalProvider]);

  // Styles available on the selected voice (delivery-style library).
  const { data: stylesData } = useApi<{ styles: { name: string; refText: string }[] }>(
    isLocalProvider && voiceId ? `/api/voices/${voiceId}/styles` : null
  );
  const voiceStyles = stylesData?.styles ?? [];
  // A resolved style is only usable when the voice actually has that style
  // reference — otherwise the server silently falls back to the default
  // reference (which reads as "the instructions did nothing").
  const styleAvailable = (name?: string) => !!name && voiceStyles.some((s) => s.name === name);
  // Instant, offline keyword preview of the delivery instructions (no API
  // call). The server-side resolve (Ollama, else keyword) runs on Generate
  // and on "Preview with local AI"; this inline preview keeps the field
  // honest before a minutes-long generation is kicked off.
  const livePreview = useMemo(() => {
    if (!deliveryInstructions.trim()) return null;
    // Engine-specific resolver.
    const r = resolveDeliveryInstructionsForEngine(deliveryInstructions);
    const chips = r.matched.map((m) => {
      if (m.startsWith('style:') && r.style && !styleAvailable(r.style)) {
        const label = DELIVERY_STYLE_LABELS[r.style as DeliveryStyle] ?? r.style;
        return `style: ${label} — no reference on this voice`;
      }
      return m;
    });
    return { chips, r, pronunciationTip: mentionsPronunciation(deliveryInstructions) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveryInstructions, voiceStyles]);
  // Measured throughput, refreshed from every submit/poll response, so the
  // in-flight ETA is based on real steps-per-second instead of constants.
  const [calibration, setCalibration] = useState<SynthesisCalibration | undefined>(undefined);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<{ id: string; durationSeconds: number; outputFormat: string } | null>(null);
  // Pocket-powered draft from "Generate Preview" — kept separate from the
  // final result so the two can never be confused on screen.
  const [previewResult, setPreviewResult] = useState<{
    id: string;
    durationSeconds: number;
    outputFormat: string;
    synthesisSeconds: number | null;
  } | null>(null);
  const cancelRef = useRef(false);

  // Captured at submit time so the in-flight card can show an estimated
  // progress bar (local CPU models report no real in-flight progress).
  const [activeGen, setActiveGen] = useState<{
    textLength: number;
    providerName: string;
    quality: SynthesisQuality;
    createdAt: string;
  } | null>(null);

  useEffect(() => {
    // Reset on every (re)mount. React StrictMode double-invokes effects in dev
    // (mount -> cleanup -> mount), so the cleanup below runs once during the
    // simulated unmount — without this reset, cancelRef would stay `true` and
    // the poll loop below would exit immediately on the first submit.
    cancelRef.current = false;
    return () => {
      cancelRef.current = true;
    };
  }, []);

  // Elapsed timer while a synthesis is in flight.
  useEffect(() => {
    if (!generating) {
      setElapsed(0);
      return;
    }
    const started = Date.now();
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(t);
  }, [generating]);

  useEffect(() => {
    const preset = searchParams.get('voice');
    if (preset && voices.length > 0 && !voiceId) {
      if (voices.some((v) => v.id === preset)) setVoiceId(preset);
      else setVoiceId(voices[0].id);
    } else if (voices.length > 0 && !voiceId) {
      setVoiceId(voices[0].id);
    }
  }, [voices, searchParams, voiceId]);

  useEffect(() => {
    if (disclosure === null && configData) setDisclosure(configData.config.audibleDisclosureDefault);
  }, [configData, disclosure]);

  const limits = configData?.config.limits;
  const maxText = limits?.maxTextLength ?? 2000;
  const minText = limits?.minTextLength ?? 10;
  const textLength = [...text].length;
  // Likely-mispronounced words in the text (acronyms, mixed-case, non-English)
  // — advisory, with a phonetic-spelling tip under the field.
  const trickyWords = useMemo(() => (text.trim() ? findTrickyWords(text) : []), [text]);

  // Estimated progress for the in-flight card, recomputed every render tick
  // (the elapsed timer above re-renders once per second while generating).
  // Elapsed derives from the server's createdAt — consistent with the history
  // page — so the estimate is accurate even on slow connections.
  const estimate = activeGen
    ? estimateSynthesisProgress({
        elapsedSeconds: (Date.now() - new Date(activeGen.createdAt).getTime()) / 1000,
        textLength: activeGen.textLength,
        providerName: activeGen.providerName,
        quality: activeGen.quality,
        calibration,
      })
    : null;

  // Pre-submit estimate of how long the current text will take at the chosen
  // quality tier (only meaningful for the local CPU providers). Uses the same
  // model as the in-flight card so the number shown matches the bar.
  const qualityNfe = NFE_BY_QUALITY[quality];
  const upfrontEstimate =
    isLocalProvider && textLength > 0
      ? estimateSynthesisProgress({
          elapsedSeconds: 0,
          textLength,
          providerName: configData?.config.provider,
          quality,
          calibration,
        })
      : null;

  interface PollGeneration {
    id: string;
    status: string;
    durationSeconds: number;
    outputFormat: string;
    textLength: number;
    providerName: string;
    kind?: string | null;
    synthesisSeconds?: number | null;
    createdAt: string;
    error?: string | null;
  }

  /**
   * Merge the resolved delivery settings with the explicit UI controls.
   * Explicit controls always win; resolved values fill the gaps. The speed
   * and pitch sliders only defer to the resolver when left at their defaults
   * (1.0× / 0 semitones). Returns `values` (what will actually be sent) plus
   * `dropped` (resolved settings that cannot be honored — e.g. a style the
   * selected voice has no reference recording for — so the UI can report
   * them instead of the server silently ignoring them).
   */
  const effectiveDelivery = (r: ResolvedDelivery | null) => {
    const num = (v: string) => {
      const n = Number(v);
      return v.trim() !== '' && Number.isFinite(n) ? n : undefined;
    };
    const dropped: string[] = [];
    let styleValue = style || r?.style || undefined;
    if (styleValue && !styleAvailable(styleValue)) {
      dropped.push(
        voiceStyles.length === 0
          ? `style "${styleValue}": this voice has no style reference recordings (add them on the voice profile page)`
          : `style "${styleValue}": no matching reference recording on this voice`
      );
      styleValue = undefined;
    }
    return {
      values: {
        style: styleValue,
        speed: speed !== 1 ? speed : (r?.speed ?? speed),
        cfgStrength: num(cfgStrength) ?? r?.cfgStrength,
        seed: num(seed),
        fixDuration: num(fixDuration),
        targetRms: num(targetRms) ?? r?.targetRms,
        crossFadeDuration: num(crossFadeDuration),
        removeSilence: removeSilence || r?.removeSilence,
        pauseProfile: (pauseProfile !== 'none' ? pauseProfile : r?.pauseProfile) ?? 'none',
        pitchSemitones: pitchSemitones !== 0 ? pitchSemitones : (r?.pitchSemitones ?? 0),
      },
      dropped,
    };
  };

  /** Server-side resolution (Ollama with a keyword fallback) on demand, so
   *  the user sees the Resolved Delivery card before committing to a
   *  minutes-long generation. */
  const previewDelivery = async () => {
    if (!deliveryInstructions.trim() || resolving || generating) return;
    setResolving(true);
    setError(null);
    setDenial(null);
    try {
      const res = await api<{
        resolved: ResolvedDelivery;
        source: 'ollama' | 'keyword';
        model?: string | null;
        note?: string;
      }>('/api/delivery/resolve', { method: 'POST', body: { instructions: deliveryInstructions } });
      setResolved({ ...res.resolved, source: res.source === 'ollama' ? 'ollama' : res.resolved.source });
      if (res.note) toast('info', res.note);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not preview delivery instructions.');
    } finally {
      setResolving(false);
    }
  };

  const generate = async (e: { preventDefault(): void }, mode: 'preview' | 'final' = 'final') => {
    e.preventDefault();
    setError(null);
    setDenial(null);
    // A preview and a final are separate artifacts: starting one clears both
    // results so the two can never be confused on screen.
    setResult(null);
    setPreviewResult(null);
    setActiveGen(null);
    setResolved(null);
    if (!voiceId) return;
    setGenerating(mode);
    setResolving(true);
    try {
      // Resolve natural-language delivery instructions into supported settings.
      // The server resolve (local Ollama, keyword fallback — never a cloud
      // API) is best-effort on the generate path: it is raced against a short
      // timeout so a slow or cold Ollama can never block the generation from
      // being queued. When it loses, the instant client-side keyword resolver
      // fills in — the same deterministic mappings, so nothing silently
      // changes. Explicit controls below always override the resolved values.
      let resolvedSettings: ResolvedDelivery | null = null;
      if (deliveryInstructions.trim()) {
        const serverResolve = api<{
          resolved: ResolvedDelivery;
          source: 'ollama' | 'keyword';
          model?: string | null;
          note?: string;
        }>('/api/delivery/resolve', { method: 'POST', body: { instructions: deliveryInstructions } }).catch(() => null);
        const resolveTimeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000));
        const res = await Promise.race([serverResolve, resolveTimeout]);
        resolvedSettings = res?.resolved ?? resolveDeliveryInstructions(deliveryInstructions);
        setResolved({
          ...resolvedSettings,
          source: res?.source === 'ollama' ? 'ollama' : resolvedSettings.source,
        });
      }
      const { values: effective } = effectiveDelivery(resolvedSettings);

      // The API returns 202 immediately — synthesis runs in a background job
      // (local CPU models take minutes). Poll the generation until it settles.
      const submitted = await api<{ generation: PollGeneration; estimate?: SynthesisCalibration }>(
        `/api/voices/${voiceId}/generate`,
        {
          method: 'POST',
          body: {
            voiceProfileId: voiceId,
            text,
            language,
            speed: effective.speed,
            stability,
            quality,
            outputFormat,
            includeAudibleDisclosure: disclosure ?? false,
            // mode drives engine choice server-side (preview → Pocket forced);
            // the selected engine still travels in `engine` for final mode.
            mode,
            // With VOICE_PROVIDER=mock (the demo default) the server picks placeholder
            // audio, so the app works without a Pocket TTS server.
            engine: configData?.config.provider === 'mock' ? undefined : activeEngine,
            style: effective.style,
            cfgStrength: effective.cfgStrength,
            seed: effective.seed,
            fixDuration: effective.fixDuration,
            targetRms: effective.targetRms,
            crossFadeDuration: effective.crossFadeDuration,
            removeSilence: effective.removeSilence,
            pauseProfile: effective.pauseProfile,
            pitchSemitones: effective.pitchSemitones,
            // Legacy delivery fields kept for historical data compatibility; the
            // sole engine's capability map drops unsupported values server-side.
            exaggeration: resolvedSettings ? (resolvedSettings as ResolvedDelivery).exaggeration : undefined,
            cfgWeight: resolvedSettings ? (resolvedSettings as ResolvedDelivery).cfgWeight : undefined,
            deliveryInstructions: deliveryInstructions.trim() || undefined,
          },
        },
      );
      if (submitted.estimate) setCalibration(submitted.estimate);
      const generationId = submitted.generation.id;
      const isPreview = submitted.generation.kind === 'preview';
      setActiveGen({
        textLength: submitted.generation.textLength ?? textLength,
        providerName: submitted.generation.providerName ?? configData?.config.provider ?? '',
        quality,
        createdAt: submitted.generation.createdAt,
      });
      let current = submitted.generation;
      let consecutivePollErrors = 0;
      while (current.status === 'processing') {
        if (cancelRef.current) return;
        await new Promise((r) => setTimeout(r, 4000));
        try {
          const poll = await api<{
            generation: PollGeneration;
            estimate?: SynthesisCalibration;
            queue?: { state: 'queued' | 'running'; nodeOnline: boolean } | null;
          }>(`/api/generations/${generationId}`);
          current = poll.generation;
          if (poll.estimate) setCalibration(poll.estimate);
          setQueueInfo(poll.queue ?? null);
          consecutivePollErrors = 0;
        } catch {
          // A transient poll failure must not abort the flow — the background
          // job keeps synthesizing regardless. Retry; only give up after many
          // consecutive failures so we never leave the user hanging.
          consecutivePollErrors += 1;
          if (consecutivePollErrors >= 10) {
            throw new ApiClientError(0, 'POLL_FAILED', 'Lost contact with the server while waiting for your audio. Check history for the result.');
          }
        }
      }
      if (current.status === 'complete') {
        const done = { id: generationId, durationSeconds: current.durationSeconds, outputFormat: current.outputFormat };
        if (isPreview) {
          setPreviewResult({ ...done, synthesisSeconds: current.synthesisSeconds ?? null });
          toast('success', 'Preview ready.');
        } else {
          setResult(done);
          toast('success', 'Audio generated. Preview it below.');
        }
      } else {
        const message = current.error ?? 'The voice provider failed to generate audio.';
        setError(message);
        toast('error', 'Generation failed.');
      }
    } catch (err) {
      // M19: enforcement denials (402/403 with an entitlement code) render as
      // a structured quota card — balance, plan context, View Plans — instead
      // of a bare error line. Other failures keep the existing message.
      const denial = asDenial(err);
      if (denial) setDenial(denial);
      setError(err instanceof ApiClientError ? err.message : 'Generation failed.');
    } finally {
      setGenerating(null);
      setResolving(false);
      setActiveGen(null);
      setQueueInfo(null);
    }
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Text-to-speech studio</h1>
        <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
          Generate clearly-labeled AI speech from text using an approved voice profile.
        </p>
      </div>

      {health?.local && !health.ok && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-rec-200 bg-rec-50 p-4 text-sm text-rec-700 dark:border-rec-900/50 dark:bg-rec-900/40 dark:text-rec-300"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div>
            <p className="font-semibold">Local voice server offline</p>
            <p className="mt-0.5">
              {health.displayName} isn&apos;t reachable at its configured address. Generation will fail until it&apos;s
              running again — this notice clears automatically once the server is back.
            </p>
          </div>
        </div>
      )}

      {voices.length === 0 && !voicesLoading ? (
        <EmptyState
          icon={<AudioWaveform className="h-10 w-10" aria-hidden />}
          title="No voices ready yet"
          description="You need at least one voice profile with uploaded samples, a consent declaration, and a ready provider status."
          action={
            <Link href="/voices/new" className="btn-primary">
              Create a voice profile
            </Link>
          }
        />
      ) : (
        <Card className="p-6">
          <form onSubmit={generate} className="flex flex-col gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Voice profile" htmlFor="voice" required>
                <Select id="voice" value={voiceId} onChange={(e) => setVoiceId(e.target.value)} required disabled={voicesLoading}>
                  {voices.length === 0 && <option value="">No ready voices</option>}
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Language" htmlFor="language">
                <Select id="language" value={language} onChange={(e) => setLanguage(e.target.value)}>
                  {(configData?.config.languages ?? [{ code: 'en-US', label: 'English (US)' }]).map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>              {/* Voice engine — Pocket TTS is the sole voice engine. */}
            <fieldset>
              <legend className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-ink-500 dark:text-paper-400">
                Voice engine
              </legend>
              <div className="grid gap-3 sm:grid-cols-2">
                {engines.map((engine) => {
                  const status = enginesData?.engines.find((e) => e.id === engine.id);
                  const selected = activeEngine === engine.id;
                  return (
                    <button
                      key={engine.id}
                      type="button"
                      onClick={() => selectEngine(engine.id)}
                      aria-pressed={selected}
                      className={`rounded-xl border p-3 text-left transition-colors ${
                        selected
                          ? 'border-signal-500 bg-signal-50 dark:bg-signal-900/20'
                          : 'border-ink-200 hover:border-ink-300 dark:border-ink-800 dark:hover:border-ink-700'
                      }`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-ink-800 dark:text-paper-100">{engine.displayName}</span>
                        {status && (
                          <span
                            aria-hidden
                            className={`h-2 w-2 shrink-0 rounded-full ${status.ok ? 'animate-pulse bg-emerald-500' : 'bg-red-500'}`}
                            title={status.detail ?? undefined}
                          />
                        )}
                      </span>
                      <span className="mt-0.5 block text-xs text-ink-500 dark:text-paper-400">{engine.tagline}</span>
                    </button>
                  );
                })}
              </div>
              {engineStatus && !engineStatus.ok && (
                <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{engineStatus.displayName} is offline right now — generation will fail until it starts.</p>
              )}
            </fieldset>

            <Field
              label="Text to speak"
              htmlFor="text"
              required
              hint={`${textLength.toLocaleString()} / ${maxText.toLocaleString()} characters · minimum ${minText}`}
              error={textLength > maxText ? `Text is too long (max ${maxText} characters).` : undefined}
            >
              <Textarea
                id="text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Type or paste the words you want spoken in this voice…"
                className="min-h-36"
                maxLength={5000}
                required
              />
              {trickyWords.length > 0 && (
                <div
                  role="status"
                  className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"
                >
                  <strong className="font-semibold">Likely tricky to pronounce:</strong>{' '}
                  {trickyWords
                    .slice(0, 6)
                    .map((w) => `“${w.word}”`)
                    .join(' · ')}
                  {trickyWords.length > 6 && ` · +${trickyWords.length - 6} more`}
                  . If any sound wrong, spell them phonetically in the text (e.g. “N‑A‑S‑A” or “eye‑tee‑em”).
                </div>
              )}
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              {show('styleReferences') && (
              <Field
                label="Delivery Style"
                htmlFor="style"
                hint={
                  isLocalProvider
                    ? voiceStyles.length > 0
                      ? `${voiceStyles.length} style reference${voiceStyles.length === 1 ? '' : 's'} available for this voice`
                      : voiceId
                        ? (
                            <>
                              No style references yet —{' '}
                              <a
                                href={`/voices/${voiceId}#delivery-styles`}
                                className="font-medium text-signal-600 underline underline-offset-2 dark:text-signal-400"
                              >
                                add them on the voice profile page
                              </a>
                            </>
                          )
                        : 'Add style references on the voice profile page'
                    : 'Only applies to local voice engines'
                }
              >
                <Select
                  id="style"
                  value={style}
                  onChange={(e) => {
                    setStyle(e.target.value);
                    setResolved((prev) => (prev ? { ...prev, style: undefined } : prev));
                  }}
                  disabled={!isLocalProvider}
                >
                  <option value="">Default (voice reference)</option>
                  {voiceStyles.map((s) => (
                    <option key={s.name} value={s.name}>
                      {DELIVERY_STYLE_LABELS[s.name as DeliveryStyle] ?? s.name}
                    </option>
                  ))}
                </Select>
              </Field>
              )}
              {show('pauseProfile') && (
              <Field
                label="Pause Profile"
                htmlFor="pauseProfile"
                hint="Silence inserted at sentence boundaries (post-processing)"
              >
                <Select id="pauseProfile" value={pauseProfile} onChange={(e) => setPauseProfile(e.target.value as PauseProfile)} disabled={!isLocalProvider}>
                  {PAUSE_PROFILE_LABELS &&
                    (Object.keys(PAUSE_PROFILE_LABELS) as PauseProfile[]).map((p) => (
                      <option key={p} value={p}>
                        {PAUSE_PROFILE_LABELS[p]}
                      </option>
                    ))}
                </Select>
              </Field>
              )}
            </div>

            <Field
              label="Voice / Delivery Instructions"
              htmlFor="deliveryInstructions"
              hint="Instructions are translated into delivery controls (speed, pitch, pauses). Live preview shows what matches."
            >
              <Textarea
                id="deliveryInstructions"
                value={deliveryInstructions}
                onChange={(e) => {
                  setDeliveryInstructions(e.target.value);
                  // The resolved summary below is stale once the text changes.
                  setResolved(null);
                }}
                placeholder='Describe how you want the audio to sound. Example: "Professional instructor tone, slightly slow, calm and confident, with natural pauses."'
                className="min-h-16"
                maxLength={2000}
              />
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={resolving && !generating}
                  disabled={!deliveryInstructions.trim() || !!generating || resolving}
                  onClick={previewDelivery}
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden />
                  Preview with local AI
                </Button>
                {livePreview && (
                  <div role="status" className="flex flex-wrap items-center gap-1.5 text-xs">
                    {livePreview.chips.length > 0 ? (
                      <>
                        <span className="text-ink-500 dark:text-paper-400">Live preview:</span>
                        {livePreview.chips.map((chip) => (
                          <Badge key={chip} tone={chip.includes('no reference') ? 'amber' : 'gray'} className="normal-case">
                            {chip}
                          </Badge>
                        ))}
                      </>
                    ) : (
                      <span className="text-ink-500 dark:text-paper-400">
                        No supported controls recognized yet — try “slightly slow”, “natural pauses”, “calm”, “louder”, or
                        “deeper”.
                      </span>
                    )}
                    {livePreview.pronunciationTip && (
                      <p className="w-full rounded-lg bg-amber-50 px-3 py-2 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
                        Pronunciation tip: spell tricky words phonetically in the text (e.g. “N‑A‑S‑A” or “eye‑tee‑em”),
                        or add a permanent override on the{" "}
                        <Link href="/settings#pronunciations" className="font-medium underline">
                          pronunciation overrides
                        </Link>{" "}
                        page — it applies to every generation without changing your text.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </Field>

            <div className="grid gap-5 sm:grid-cols-2">
              {show('speed') && (
                <Field label={`Speaking speed: ${speed.toFixed(2)}×`} htmlFor="speed">
                  <Input
                    id="speed"
                    type="range"
                    min={0.5}
                    max={2}
                    step={0.05}
                    value={speed}
                    onChange={(e) => setSpeed(Number(e.target.value))}
                  />
                </Field>
              )}
              {show('stability') && (
                <Field label={`Stability / expressiveness: ${Math.round(stability * 100)}%`} htmlFor="stability">
                  <Input
                    id="stability"
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={stability}
                    onChange={(e) => setStability(Number(e.target.value))}
                  />
                </Field>
              )}
              {show('quality') && (
                <Field
                  label="Quality / speed"
                  htmlFor="quality"
                  hint={                    isLocalProvider
                      ? textLength > 0 && upfrontEstimate
                        ? `NFE ${qualityNfe} diffusion steps · est. ${formatEstimateRemaining(upfrontEstimate.etaSeconds)} for this text`
                        : `NFE ${qualityNfe} diffusion steps`
                      : 'Only applies to local voice engines'
                  }
                >
                  <Select id="quality" value={quality} onChange={(e) => setQuality(e.target.value as SynthesisQuality)}>
                    <option value="fast">Fastest — ~10× faster, rougher timbre</option>
                    <option value="balanced">Balanced — ~6× faster, decent quality</option>
                    <option value="high">High quality — best timbre, still ~3× faster</option>
                  </Select>
                </Field>
              )}
              <Field label="Output format" htmlFor="format">
                <Select id="format" value={outputFormat} onChange={(e) => setOutputFormat(e.target.value as 'wav' | 'mp3')}>
                  <option value="wav">WAV (uncompressed)</option>
                  <option value="mp3">MP3 (smaller, needs FFmpeg)</option>
                </Select>
              </Field>
            </div>

            <label className="flex items-start gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
              <input
                type="checkbox"
                checked={disclosure ?? false}
                onChange={(e) => setDisclosure(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-ink-300 text-signal-600 focus:ring-signal-500 dark:border-ink-600 dark:text-signal-400"
              />
              <span className="text-sm text-ink-600 dark:text-paper-300">
                <strong className="font-semibold">Prepend an audible disclosure</strong> — a short tone sequence at the
                start of the audio marking it as AI-generated.
              </span>
            </label>

            {show('cfgStrength') || show('seed') || show('fixDuration') || show('targetRms') || show('crossFade') || show('pitch') || show('removeSilence') ? (
            <details className="group rounded-xl border border-ink-200 dark:border-ink-800">
              <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium text-ink-700 dark:text-paper-200">
                <span>Advanced Voice Controls</span>
                <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden />
              </summary>
              <div className="grid gap-4 border-t border-ink-200 p-4 sm:grid-cols-2 dark:border-ink-800">
                {show('cfgStrength') && (
                  <Field
                    label={`Style Fidelity / Guidance Strength${cfgStrength ? `: ${cfgStrength}` : ''}`}
                    htmlFor="cfgStrength"
                    hint="0–5. Higher = follow the reference voice more closely (default 2)"
                  >
                    <Input
                      id="cfgStrength"
                      type="number"
                      min={0}
                      max={5}
                      step={0.1}
                      value={cfgStrength}
                      onChange={(e) => setCfgStrength(e.target.value)}
                      placeholder="default"
                      disabled={!isLocalProvider}
                    />
                  </Field>
                )}
                {show('seed') && (
                  <Field label="Seed" htmlFor="seed" hint="Fixed seed = reproducible audio; -1 = random">
                    <Input
                      id="seed"
                      type="number"
                      min={-1}
                      step={1}
                      value={seed}
                      onChange={(e) => setSeed(e.target.value)}
                      placeholder="random"
                      disabled={!isLocalProvider}
                    />
                  </Field>
                )}
                {show('fixDuration') && (
                  <Field label="Exact Duration" htmlFor="fixDuration" hint="Seconds — force the audio to this length (optional)">
                    <Input
                      id="fixDuration"
                      type="number"
                      min={0.1}
                      step={0.1}
                      value={fixDuration}
                      onChange={(e) => setFixDuration(e.target.value)}
                      placeholder="auto"
                      disabled={!isLocalProvider}
                    />
                  </Field>
                )}
                {show('targetRms') && (
                  <Field label="Target Loudness" htmlFor="targetRms" hint="0.01–0.3 RMS; louder = higher (default 0.1)">
                    <Input
                      id="targetRms"
                      type="number"
                      min={0.01}
                      max={0.3}
                      step={0.01}
                      value={targetRms}
                      onChange={(e) => setTargetRms(e.target.value)}
                      placeholder="default"
                      disabled={!isLocalProvider}
                    />
                  </Field>
                )}
                {show('crossFade') && (
                  <Field label="Cross-Fade Duration" htmlFor="crossFadeDuration" hint="Seconds between text chunks (default 0.15)">
                    <Input
                      id="crossFadeDuration"
                      type="number"
                      min={0}
                      max={1}
                      step={0.05}
                      value={crossFadeDuration}
                      onChange={(e) => setCrossFadeDuration(e.target.value)}
                      placeholder="default"
                      disabled={!isLocalProvider}
                    />
                  </Field>
                )}
                {show('pitch') && (
                  <Field label={`Post-Processing Pitch: ${pitchSemitones > 0 ? '+' : ''}${pitchSemitones} st`} htmlFor="pitch" hint="Duration preserved; not a native engine control">
                    <Input
                      id="pitch"
                      type="range"
                      min={-12}
                      max={12}
                      step={1}
                      value={pitchSemitones}
                      onChange={(e) => setPitchSemitones(Number(e.target.value))}
                      disabled={!isLocalProvider}
                    />
                  </Field>
                )}
                {show('pitch') && (
                  <Field label={`Post-Processing Pitch: ${pitchSemitones > 0 ? '+' : ''}${pitchSemitones} st`} htmlFor="pitch" hint="Duration preserved; not a native engine control">
                    <Input
                      id="pitch"
                      type="range"
                      min={-12}
                      max={12}
                      step={1}
                      value={pitchSemitones}
                      onChange={(e) => setPitchSemitones(Number(e.target.value))}
                      disabled={!isLocalProvider}
                    />
                  </Field>
                )}
                {show('removeSilence') && (
                  <label className="flex items-center gap-2 text-sm text-ink-600 dark:text-paper-300">
                    <input
                      type="checkbox"
                      checked={removeSilence}
                      onChange={(e) => setRemoveSilence(e.target.checked)}
                      className="h-4 w-4 rounded border-ink-300 text-signal-600 focus:ring-signal-500 dark:border-ink-600 dark:text-signal-400"
                      disabled={!isLocalProvider}
                    />
                    Remove silence (trim leading/trailing)
                  </label>
                )}
              </div>
              <p className="border-t border-ink-200 px-4 py-2 text-xs text-ink-500 dark:border-ink-800 dark:text-paper-400">
                These map to real engine parameters where they exist; pitch and pause control are labeled as
                post-processing because the current engines have no native controls for them.
              </p>
            </details>
            ) : null}

            <div className="flex items-center justify-between gap-4">
              <p className="flex flex-wrap items-center gap-1.5 font-mono text-xs uppercase tracking-[0.12em] text-ink-500 dark:text-paper-400">
                <Sparkles className="h-3.5 w-3.5 text-signal-500" aria-hidden />
                Engine: {engines.find((e) => e.id === activeEngine)?.displayName ?? activeEngine}
                {engineStatus && (
                  <Badge tone={engineStatus.ok ? 'green' : 'red'} className="normal-case">
                    <span
                      aria-hidden
                      className={`mr-1 inline-block h-1.5 w-1.5 rounded-full ${engineStatus.ok ? 'animate-pulse bg-emerald-500' : 'bg-red-500'}`}
                    />
                    {engineStatus.ok ? 'Server online' : 'Server offline'}
                  </Badge>
                )}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {/* Pocket-powered draft — always Pocket regardless of the
                    selected engine; the server enforces it via mode=preview. */}
                <Button
                  type="button"
                  variant="secondary"
                  loading={generating === 'preview'}
                  disabled={
                    textLength < minText ||
                    textLength > maxText ||
                    !voiceId ||
                    (!!generating && generating !== 'preview') ||
                    // Preview always synthesizes with Pocket — if its server is
                    // down, surface that from the health endpoint instead of
                    // failing opaquely (or silently using another engine).
                    (!!engineStatusPocket && !engineStatusPocket.ok)
                  }
                  title={
                    engineStatusPocket && !engineStatusPocket.ok
                      ? 'Pocket TTS is currently unavailable, so a fast preview could not be generated.'
                      : undefined
                  }
                  onClick={(e) => generate(e, 'preview')}
                >
                  <Zap className="h-4 w-4" aria-hidden />
                  {generating === 'preview' ? 'Generating Preview…' : 'Generate Preview'}
                </Button>
                <Button
                  type="submit"
                  loading={generating === 'final'}
                  disabled={textLength < minText || textLength > maxText || !voiceId || generating === 'preview'}
                >
                  {generating === 'final' ? (
                    <Waveform seed="studio-generating" bars={7} className="h-3.5 w-6" barClassName="w-[2px] bg-ink-800" />
                  ) : (
                    <AudioWaveform className="h-4 w-4" aria-hidden />
                  )}
                  {generating === 'final' ? 'Synthesizing…' : 'Generate'}
                </Button>
              </div>
            </div>

            {denial && <DenialCard denial={denial} className="mb-3" />}
            {error && (
              <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
                {error}
              </p>
            )}
          </form>
        </Card>
      )}

      {/* Director Panel — AI-directed voice production */}
      <DirectorPanel
        script={text}
        deliveryInstructions={deliveryInstructions}
        voiceId={voiceId}
        voiceName={voices.find((v) => v.id === voiceId)?.name}
        engine={activeEngine}
      />

      {/* Resolved delivery summary — shown after the instructions are resolved
          (via "Preview with local AI" or on Generate). Shows the effective
          values (explicit controls override), and reports anything that can't
          be honored instead of silently ignoring it. */}
      {resolved && (
        <Card className="flex flex-col gap-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold">
              <Sparkles className="h-4 w-4 text-signal-500" aria-hidden />
              Resolved Delivery
            </h2>
            <Badge tone={resolved.source === 'ollama' ? 'blue' : 'gray'}>
              {resolved.source === 'ollama' ? 'Local LLM resolver' : 'Keyword resolver'}
            </Badge>
          </div>
          {resolved.matched.length === 0 && !resolved.targetRms && !resolved.removeSilence ? (
            <p role="status" className="rounded-lg bg-ink-50 px-3 py-2 text-sm text-ink-600 dark:bg-ink-900/40 dark:text-paper-300">
              These instructions didn’t map to any supported control. Try words like “slightly slow”, “natural pauses”,
              “calm”, “louder”, or “deeper”.
            </p>
          ) : (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-3">
              {(() => {
                const eff = effectiveDelivery(resolved).values;
                return [
                  ['Style', eff.style ? (DELIVERY_STYLE_LABELS[eff.style as DeliveryStyle] ?? eff.style) : 'Default'],
                  ['Speed', eff.speed !== undefined ? `${eff.speed.toFixed(2)}×` : 'Default'],
                  ['Style Fidelity', eff.cfgStrength !== undefined ? String(eff.cfgStrength) : 'Default'],
                  ['Loudness', eff.targetRms !== undefined ? String(eff.targetRms) : 'Default'],
                  ['Pauses', eff.pauseProfile && eff.pauseProfile !== 'none' ? PAUSE_PROFILE_LABELS[eff.pauseProfile] : 'Default'],
                  ['Pitch', eff.pitchSemitones ? `${eff.pitchSemitones > 0 ? '+' : ''}${eff.pitchSemitones} st` : 'Default'],
                  ['Remove silence', eff.removeSilence ? 'Yes' : 'Default'],
                ].map(([label, value]) => (
                  <div key={label as string}>
                    <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">{label}</dt>
                    <dd className="mt-0.5 font-medium">{value}</dd>
                  </div>
                ));
              })()}
            </dl>
          )}
          {(() => {
            const eff2 = effectiveDelivery(resolved);
            const unmet = [...eff2.dropped, ...resolved.unmatched];
            return unmet.length > 0 ? (
              <div className="flex flex-col gap-1">
                <p role="status" className="rounded-lg bg-ink-50 px-3 py-2 text-xs text-ink-600 dark:bg-ink-900/40 dark:text-paper-300">
                  Skipped: {unmet.join(' · ')}
                </p>
                {eff2.dropped.length > 0 && (
                  <a
                    href={`/voices/${voiceId}#delivery-styles`}
                    className="px-1 text-xs font-medium text-signal-600 underline underline-offset-2 dark:text-signal-400"
                  >
                    Add style references for this voice
                  </a>
                )}
              </div>
            ) : null;
          })()}
          <p className="text-xs text-ink-400 dark:text-paper-500">
            Shows what will actually be sent on Generate — the explicit controls above override resolved instructions.
          </p>
        </Card>
      )}

      {/* In-flight progress */}
      {generating && !result && !previewResult && (
        <Card className="flex flex-col items-center gap-3 p-8 text-center">
          <div className="flex items-center gap-3">
            <Waveform seed="studio-progress" bars={9} className="h-6 w-12" barClassName="w-[3px] bg-signal-500" />
            <h2 className="font-display text-lg font-semibold">
              {queueInfo?.state === 'queued'
                ? 'Waiting for the generation server…'
                : generating === 'preview'
                  ? 'Generating your preview…'
                  : 'Synthesizing your audio…'}
            </h2>
          </div>
          {queueInfo?.state === 'queued' ? (
            <p role="status" className="max-w-md text-sm text-ink-500 dark:text-paper-400">
              {queueInfo.nodeOnline
                ? 'Your request is queued and starts as soon as the generation server is free.'
                : 'No generation server is online right now. Your request starts as soon as one connects; if none does within 15 minutes it is cancelled and your credits are returned.'}{' '}
              You can leave this page and check{' '}
              <a href="/history" className="font-medium text-signal-600 underline underline-offset-2 dark:text-signal-400">
                history
              </a>{' '}
              later.
            </p>
          ) : (
          <>
          <p className="max-w-md text-sm text-ink-500 dark:text-paper-400">
            {configData?.config.providerDisplayName ?? 'The voice provider'} is generating your speech. Local CPU models
            can take several minutes — you can leave this page and check back in{' '}
            <a href="/history" className="font-medium text-signal-600 underline underline-offset-2 dark:text-signal-400">
              history
            </a>
            .
          </p>
          <div className="w-full max-w-sm">
            <Progress value={Math.round((estimate?.progress ?? 0) * 100)} label="Estimated synthesis progress" />
            <p role="status" aria-live="polite" className="mt-2 font-mono text-xs text-ink-500 dark:text-paper-400">
              {Math.round((estimate?.progress ?? 0) * 100)}%
              {estimate?.estimated ? ' estimated' : ''}
              {estimate && estimate.etaSeconds > 0 && ` · about ${formatEstimateRemaining(estimate.etaSeconds)} left`}
              {estimate?.calibrated &&
                (calibration ? (
                  <>
                    {' · '}
                    <Tooltip label={formatCalibrationSummary(calibration) ?? 'Measured throughput'}>measured</Tooltip>
                  </>
                ) : (
                  ' · measured'
                ))}
              {` · elapsed ${formatDuration(elapsed)}`}
            </p>
          </div>
          </>
          )}
        </Card>
      )}

      {/* Pocket preview — a lightweight working draft, kept visually distinct
          from (and never replacing) the final generation. */}
      {previewResult && (
        <Card className="flex flex-col gap-3 border-dashed p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 font-semibold">
              <Badge tone="blue">PREVIEW</Badge>
              Pocket TTS • Fast CPU Preview
            </h2>
            <span className="font-mono text-xs text-ink-500 dark:text-paper-400">
              {previewResult.outputFormat.toUpperCase()} · {Math.round(previewResult.durationSeconds)}s
              {previewResult.synthesisSeconds != null && ` · generated in ${previewResult.synthesisSeconds.toFixed(1)}s`}
            </span>
          </div>
          <AudioPlayer
            src={`/api/generations/${previewResult.id}/audio`}
            downloadUrl={`/api/generations/${previewResult.id}/audio?download=1`}
            duration={previewResult.durationSeconds}
            label="AI-generated preview (Pocket TTS draft)"
          />
          <div className="flex items-center justify-between gap-3">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={generating === 'preview'}
              disabled={textLength < minText || textLength > maxText || !voiceId || generating === 'final'}
              onClick={(e) => generate(e, 'preview')}
            >
              <Zap className="h-3.5 w-3.5" aria-hidden />
              Regenerate Preview
            </Button>
            <span className="font-mono text-xs text-ink-500 dark:text-paper-400">Working draft — not final audio</span>
          </div>
          <p className="text-xs text-ink-500 dark:text-paper-400">
            This is a fast working draft for iterating on your script. The final audio may differ — generate it with
            the selected voice engine below. This preview was synthesized by AI. {configData?.config.disclosureText ?? ''}
          </p>
        </Card>
      )}

      {/* Result */}
      {result && (
        <Card className="flex flex-col gap-3 p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 font-semibold">
              <Badge tone="green">AI-generated</Badge>
              Your generation
            </h2>
            <span className="font-mono text-xs text-ink-500 dark:text-paper-400">
              {result.outputFormat.toUpperCase()} · {Math.round(result.durationSeconds)}s
            </span>
          </div>
          <AudioPlayer
            src={`/api/generations/${result.id}/audio`}
            downloadUrl={`/api/generations/${result.id}/audio?download=1`}
            duration={result.durationSeconds}
            label="Generated AI speech"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <a href={`/editor/${result.id}`} className="btn-secondary !py-1.5 !text-xs">
              <Scissors className="h-4 w-4" aria-hidden />
              Edit audio
            </a>
            <p className="font-mono text-xs text-ink-500 dark:text-paper-400">
              This audio was synthesized by AI. {configData?.config.disclosureText ?? ''}
            </p>
          </div>
        </Card>
      )}
    </div>
  );
}
