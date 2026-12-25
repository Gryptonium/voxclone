'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import {
  Brain, ChevronDown, Wand2, RotateCcw, Play, Download, Scissors,
  AlertCircle, GitCompare, Cpu, Globe, Timer, Zap, Sparkles, X,
  ArrowRight, Check,
} from 'lucide-react';
import { Button, Card, Field, Select, Textarea } from '@/components/ui';
import { cn } from '@/components/ui';
import { AudioPlayer } from '@/components/audio-player';
import { api, ApiClientError, formatDuration } from '@/lib/client';
import { asDenial, type DenialInfo } from '@/lib/display';
import { DenialCard } from '@/components/denial-card';
import { PresetSelector } from './preset-selector';
import { DeliveryPlanView } from './delivery-plan-view';
import { DirectorStatusBadge } from './director-status-badge';
import { NarrationMasteringPanel } from './narration-mastering-panel';
import {
  analyzeScript,
  DIRECTOR_PRESETS,
  type DeliveryPlan,
  type DirectorSegment,
  type DirectorPreset,
  type DirectorStatus,
  type DirectorProfile,
  type OllamaHealthStatus,
} from '@/lib/director';
import { DIRECTOR_PROFILES, DIRECTOR_PROFILE_LABELS, selectModelForProfile } from '@/lib/director/types';
import type { NarrationJob } from '@/lib/director/generation';

interface DirectorPanelProps {
  script: string;
  deliveryInstructions: string;
  voiceId: string;
  /** Display name of the selected voice profile (for truthful result metadata). */
  voiceName?: string;
  /** TTS engine for generation (Pocket TTS is the sole voice engine). */
  engine?: string;
  onPlanGenerated?: (plan: DeliveryPlan) => void;
}

/** Background enhancement job status. */
type EnhanceStatus = 'idle' | 'queued' | 'analyzing' | 'complete' | 'failed' | 'cancelled';

export function DirectorPanel({
  script,
  deliveryInstructions,
  voiceId,
  voiceName,
  engine = 'pocket',
  onPlanGenerated,
}: DirectorPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState<DirectorPreset>(
    DIRECTOR_PRESETS.find((p) => p.id === 'professional-instructor') ?? DIRECTOR_PRESETS[0]
  );
  const [customInstructions, setCustomInstructions] = useState('');
  const [status, setStatus] = useState<DirectorStatus>('idle');
  const [plan, setPlan] = useState<DeliveryPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  // M19: last structured enforcement denial (quota/plan), rendered by DenialCard.
  const [denial, setDenial] = useState<DenialInfo | null>(null);
  const [quality, setQuality] = useState<'fast' | 'balanced' | 'high'>('balanced');

  // --- Director Intelligence state ---
  const [analysisEngine, setAnalysisEngine] = useState<AnalysisEngine>('auto');
  const [analysisProfile, setAnalysisProfile] = useState<DirectorProfile>('balanced');
  const [ollamaStatus, setOllamaStatus] = useState<OllamaHealthStatus | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>('');

  // --- AI Enhancement state ---
  const [enhanceStatus, setEnhanceStatus] = useState<EnhanceStatus>('idle');
  const [enhanceJobId, setEnhanceJobId] = useState<string | null>(null);
  const [aiPlan, setAiPlan] = useState<DeliveryPlan | null>(null);
  const [enhanceElapsed, setEnhanceElapsed] = useState(0);
  const [enhanceError, setEnhanceError] = useState<string | null>(null);
  const [showAiResult, setShowAiResult] = useState(false);
  const enhanceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const enhanceStartTimeRef = useRef<number>(0);
  const enhancePollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // --- Compare state ---
  const [comparePlan, setComparePlan] = useState<DeliveryPlan | null>(null);
  const [showCompare, setShowCompare] = useState(false);
  const [isComparing, setIsComparing] = useState(false);

  // Fetch Ollama status on expand
  useEffect(() => {
    if (expanded && !ollamaStatus) {
      api<OllamaHealthStatus>('/api/director/ollama-status')
        .then(setOllamaStatus)
        .catch(() => setOllamaStatus({ available: false, models: [], endpoint: '' }));
    }
  }, [expanded, ollamaStatus]);

  const resolvedModel = ollamaStatus?.available
    ? (selectedModel || selectModelForProfile(ollamaStatus.models, analysisProfile, ollamaStatus.selectedModel) || '')
    : '';

  // Narration job state
  const [narrationJobId, setNarrationJobId] = useState<string | null>(null);
  const [narrationJob, setNarrationJob] = useState<NarrationJob | null>(null);
  const [isGeneratingNarration, setIsGeneratingNarration] = useState(false);
  const [narrationResult, setNarrationResult] = useState<{
    audioUrl: string;
    duration: number;
    segmentCount: number;
    generationTimeMs: number;
    /** Truthful metadata: exactly what drove this generation request. */
    voice: string;
    preset: string;
    quality: string;
    engine: string;
  } | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const effectiveInstructions = selectedPreset.id === 'custom'
    ? customInstructions
    : selectedPreset.deliveryInstructions || deliveryInstructions;

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (enhanceTimerRef.current) clearInterval(enhanceTimerRef.current);
      if (enhancePollRef.current) clearInterval(enhancePollRef.current);
    };
  }, []);

  // ===================================================================
  // INSTANT ANALYSIS — deterministic plan, returns immediately
  // ===================================================================

  const handleAnalyze = useCallback(async () => {
    if (!script.trim()) {
      setError('Enter a narration script before analyzing.');
      return;
    }
    setStatus('analyzing');
    setError(null);
    setComparePlan(null);
    setShowCompare(false);
    setEnhanceStatus('idle');
    setAiPlan(null);
    setShowAiResult(false);

    try {
      const res = await api<{
        mode: string;
        plan: DeliveryPlan;
        source: string;
        model?: string;
        profile?: DirectorProfile;
        analysisTimeMs: number;
      }>('/api/director/analyze', {
        method: 'POST',
        body: {
          script,
          deliveryInstructions: effectiveInstructions,
          presetId: selectedPreset.id !== 'custom' ? selectedPreset.id : undefined,
          engine: analysisEngine,
          profile: analysisProfile,
          modelOverride: selectedModel || undefined,
        },
      });

      setPlan(res.plan);
      setStatus('plan-ready');
      onPlanGenerated?.(res.plan);
    } catch (err) {
      setStatus('error');
      setError(err instanceof ApiClientError ? err.message : 'Analysis failed.');
    }
  }, [script, effectiveInstructions, selectedPreset, analysisEngine, analysisProfile, selectedModel, onPlanGenerated]);

  // ===================================================================
  // AI ENHANCEMENT — background job
  // ===================================================================

  const handleImproveWithAI = useCallback(async () => {
    if (!plan || !script.trim()) return;
    if (enhanceStatus === 'queued' || enhanceStatus === 'analyzing') return;

    setEnhanceStatus('queued');
    setEnhanceError(null);
    setAiPlan(null);
    setShowAiResult(false);
    enhanceStartTimeRef.current = Date.now();
    setEnhanceElapsed(0);

    // Start elapsed timer
    enhanceTimerRef.current = setInterval(() => {
      setEnhanceElapsed(Date.now() - enhanceStartTimeRef.current);
    }, 500);

    try {
      const res = await api<{ jobId: string; status: string; profile: string }>(
        '/api/director/enhance',
        {
          method: 'POST',
          body: {
            script,
            deliveryInstructions: effectiveInstructions,
            presetId: selectedPreset.id !== 'custom' ? selectedPreset.id : undefined,
            profile: analysisProfile,
            modelOverride: selectedModel || undefined,
            localPlan: plan,
          },
        }
      );

      setEnhanceJobId(res.jobId);
      setEnhanceStatus('analyzing');

      // Poll for completion
      enhancePollRef.current = setInterval(async () => {
        try {
          const poll = await api<{
            id: string;
            status: string;
            aiPlan: DeliveryPlan | null;
            error?: string;
            model?: string;
            elapsedMs: number;
          }>(`/api/director/enhance?jobId=${res.jobId}`);

          if (poll.status === 'complete') {
            setEnhanceStatus('complete');
            setAiPlan(poll.aiPlan);
            setShowAiResult(true);
            stopEnhanceTimers();
          } else if (poll.status === 'failed') {
            setEnhanceStatus('failed');
            setEnhanceError(poll.error || 'AI enhancement failed.');
            stopEnhanceTimers();
          } else if (poll.status === 'cancelled') {
            setEnhanceStatus('cancelled');
            stopEnhanceTimers();
          }
          // 'queued' and 'analyzing' — keep polling
        } catch {
          // Transient poll failure
        }
      }, 3000);
    } catch (err) {
      setEnhanceStatus('failed');
      setEnhanceError(err instanceof ApiClientError ? err.message : 'Failed to start AI enhancement.');
      stopEnhanceTimers();
    }
  }, [plan, script, effectiveInstructions, selectedPreset, analysisProfile, selectedModel, enhanceStatus]);

  const handleCancelEnhance = useCallback(async () => {
    if (enhanceJobId) {
      try {
        await api(`/api/director/enhance?jobId=${enhanceJobId}`, { method: 'DELETE' });
      } catch { /* ignore */ }
    }
    setEnhanceStatus('cancelled');
    stopEnhanceTimers();
  }, [enhanceJobId]);

  const stopEnhanceTimers = useCallback(() => {
    if (enhanceTimerRef.current) { clearInterval(enhanceTimerRef.current); enhanceTimerRef.current = null; }
    if (enhancePollRef.current) { clearInterval(enhancePollRef.current); enhancePollRef.current = null; }
  }, []);

  const handleUseAIPlan = useCallback(() => {
    if (!aiPlan) return;
    setPlan(aiPlan);
    setShowAiResult(false);
    setEnhanceStatus('idle');
    setAiPlan(null);
    onPlanGenerated?.(aiPlan);
  }, [aiPlan, onPlanGenerated]);

  const handleKeepLocalPlan = useCallback(() => {
    setShowAiResult(false);
    setEnhanceStatus('idle');
    // Keep aiPlan for potential compare later
  }, []);

  const handleComparePlans = useCallback(() => {
    if (!plan || !aiPlan) return;
    setComparePlan(aiPlan);
    setShowCompare(true);
  }, [plan, aiPlan]);

  // ===================================================================
  // SEGMENT GENERATION & NARRATION (unchanged logic)
  // ===================================================================

  const handleSegmentGenerate = useCallback(async (segmentId: number) => {
    if (!plan || !voiceId) return;
    const segment = plan.segments.find((s) => s.id === segmentId);
    if (!segment) return;

    setPlan((prev) => prev ? {
      ...prev,
      segments: prev.segments.map((s) =>
        s.id === segmentId ? { ...s, status: 'generating' as const } : s
      ),
    } : prev);
    setStatus('generating');

    try {
      const res = await api<{ result: { segmentId: number; status: string; audioUrl?: string; durationSeconds?: number; generationTimeMs: number; error?: string } }>(
        '/api/director/generate-segment',
        { method: 'POST', body: { segment, voiceId, quality, engine } }
      );

      setPlan((prev) => prev ? {
        ...prev,
        segments: prev.segments.map((s) =>
          s.id === segmentId ? {
            ...s,
            status: res.result.status === 'complete' ? 'complete' as const : 'error' as const,
            audioUrl: res.result.audioUrl,
            audioDuration: res.result.durationSeconds,
            generationTimeMs: res.result.generationTimeMs,
            generationError: res.result.error,
          } : s
        ),
      } : prev);
      setStatus('plan-ready');
    } catch (err) {
      // M19: quota denials on the retry path render plan/quota context too.
      const denial = asDenial(err);
      if (denial) setDenial(denial);
      setPlan((prev) => prev ? {
        ...prev,
        segments: prev.segments.map((s) =>
          s.id === segmentId ? {
            ...s,
            status: 'error' as const,
            generationError: err instanceof ApiClientError ? err.message : 'Generation failed',
          } : s
        ),
      } : prev);
      setStatus('plan-ready');
    }
  }, [plan, voiceId, quality, engine]);

  const handleGenerateFullNarration = useCallback(async () => {
    if (!plan || !voiceId) return;

    setIsGeneratingNarration(true);
    setNarrationResult(null);
    setError(null);
    setStatus('generating');

    try {
      const res = await api<{ jobId: string; totalSegments: number }>(
        '/api/director/generate-narration',
        { method: 'POST', body: { plan: { ...plan, quality }, voiceId, quality, engine } }
      );

      setNarrationJobId(res.jobId);

      const pollJob = async () => {
        try {
          const poll = await api<{
            jobId: string; status: string; currentSegment: number; totalSegments: number;
            segmentResults: Array<{ segmentId: number; status: string; audioUrl?: string; durationSeconds?: number; generationTimeMs: number }>;
            assembledAudioUrl?: string; totalDurationSeconds: number; totalGenerationTimeMs: number; error?: string;
          }>(`/api/director/generate-narration?jobId=${res.jobId}`);

          setNarrationJob(poll as unknown as NarrationJob);

          if (plan) {
            setPlan((prev) => prev ? {
              ...prev,
              segments: prev.segments.map((s) => {
                const pr = poll.segmentResults.find((r) => r.segmentId === s.id);
                return pr ? { ...s, status: pr.status === 'complete' ? 'complete' as const : pr.status === 'error' ? 'error' as const : s.status, audioUrl: pr.audioUrl ?? s.audioUrl, audioDuration: pr.durationSeconds ?? s.audioDuration, generationTimeMs: pr.generationTimeMs ?? s.generationTimeMs } : s;
              }),
            } : prev);
          }

          if (poll.status === 'complete' || poll.status === 'partial' || poll.status === 'error') {
            setIsGeneratingNarration(false);
            if (poll.status === 'error') {
              setError(poll.error ?? 'Narration generation failed.');
              setStatus('error');
            } else {
              setNarrationResult({
                audioUrl: poll.assembledAudioUrl ?? '',
                duration: poll.totalDurationSeconds,
                segmentCount: poll.segmentResults.filter((r) => r.status === 'complete').length,
                voice: voiceName ?? voiceId,
                preset: selectedPreset.name,
                quality,
                engine,
                generationTimeMs: poll.totalGenerationTimeMs,
              });
              setStatus('complete');
            }
            if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
          }
        } catch { /* transient */ }
      };

      pollRef.current = setInterval(pollJob, 3000);
      await pollJob();
    } catch (err) {
      setIsGeneratingNarration(false);
      // M19: structured enforcement denials surface plan/quota context.
      const denial = asDenial(err);
      if (denial) setDenial(denial);
      setError(err instanceof ApiClientError ? err.message : 'Failed to start narration generation.');
      setStatus('error');
    }
  }, [plan, voiceId, quality, engine]);

  const handleCancelNarration = useCallback(async () => {
    if (!narrationJobId) return;
    try { await api(`/api/director/generate-narration?jobId=${narrationJobId}`, { method: 'DELETE' }); } catch { /* */ }
    setIsGeneratingNarration(false);
    setStatus('plan-ready');
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, [narrationJobId]);

  const handleSegmentUpdate = useCallback((id: number, updates: Partial<DirectorSegment>) => {
    setPlan((prev) => prev ? { ...prev, segments: prev.segments.map((seg) => seg.id === id ? { ...seg, ...updates } : seg) } : prev);
    setPlan((prev) => prev ? { ...prev, segments: prev.segments.map((seg) => seg.id === id && seg.status === 'complete' ? { ...seg, status: 'pending' as const } : seg) } : prev);
  }, []);

  const handleSegmentSplit = useCallback((segmentId: number, cursorPosition: number) => {
    setPlan((prev) => {
      if (!prev) return prev;
      const idx = prev.segments.findIndex((s) => s.id === segmentId);
      if (idx === -1) return prev;
      const seg = prev.segments[idx];
      const textA = seg.text.slice(0, cursorPosition).trim();
      const textB = seg.text.slice(cursorPosition).trim();
      if (!textA || !textB) return prev;
      const newSegments: DirectorSegment[] = [];
      let nextId = 1;
      for (const s of prev.segments) {
        if (s.id === segmentId) {
          newSegments.push({ ...s, id: nextId++, text: textA, status: 'pending', audioUrl: undefined });
          newSegments.push({ ...s, id: nextId++, text: textB, status: 'pending', audioUrl: undefined, pauseAfterMs: 200 });
        } else { newSegments.push({ ...s, id: nextId++ }); }
      }
      const wordCount = newSegments.reduce((acc, s) => acc + s.text.split(/\s+/).length, 0);
      return { ...prev, segments: newSegments, estimatedDurationSeconds: Math.round((wordCount / 150) * 60 / (prev.overall.speed ?? 1)) };
    });
  }, []);

  const handleSegmentMerge = useCallback((segmentId: number) => {
    setPlan((prev) => {
      if (!prev) return prev;
      const idx = prev.segments.findIndex((s) => s.id === segmentId);
      if (idx === -1 || idx === prev.segments.length - 1) return prev;
      const segA = prev.segments[idx];
      const segB = prev.segments[idx + 1];
      const mergedText = `${segA.text} ${segB.text}`;
      const newSegments: DirectorSegment[] = [];
      let nextId = 1;
      for (let i = 0; i < prev.segments.length; i++) {
        if (i === idx) { newSegments.push({ ...segA, id: nextId++, text: mergedText, status: 'pending' as const, audioUrl: undefined, pauseAfterMs: segA.pauseAfterMs }); }
        else if (i === idx + 1) { continue; }
        else { newSegments.push({ ...prev.segments[i], id: nextId++ }); }
      }
      const wordCount = newSegments.reduce((acc, s) => acc + s.text.split(/\s+/).length, 0);
      return { ...prev, segments: newSegments, estimatedDurationSeconds: Math.round((wordCount / 150) * 60 / (prev.overall.speed ?? 1)) };
    });
  }, []);

  const handleReset = useCallback(() => {
    setPlan(null);
    setComparePlan(null);
    setShowCompare(false);
    setStatus('idle');
    setError(null);
    setEnhanceStatus('idle');
    setEnhanceJobId(null);
    setAiPlan(null);
    setShowAiResult(false);
    setEnhanceError(null);
    setNarrationResult(null);
    setNarrationJobId(null);
    setNarrationJob(null);
    setEnhanceElapsed(0);
    stopEnhanceTimers();
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, [stopEnhanceTimers]);

  const generatedCount = plan?.segments.filter((s) => s.status === 'complete' || s.status === 'cached').length ?? 0;
  const totalSegments = plan?.segments.length ?? 0;

  return (
    <div className="flex flex-col gap-4">
      {/* Director Header */}
      <Card className="p-4">
        <div className="flex items-center justify-between">
          <button onClick={() => setExpanded(!expanded)} className="flex items-center gap-2 text-left">
            <Brain className="h-5 w-5 text-signal-500" aria-hidden />
            <div>
              <h2 className="font-display text-base font-semibold">DIRECTOR</h2>
              <p className="text-xs text-ink-500 dark:text-paper-400">AI-directed voice production</p>
            </div>
            <ChevronDown className={cn('h-4 w-4 text-ink-400 transition-transform', expanded && 'rotate-180')} aria-hidden />
          </button>
          {status !== 'idle' && <DirectorStatusBadge status={status} />}
        </div>

        {expanded && (
          <div className="mt-4 flex flex-col gap-4 border-t border-ink-100 pt-4 dark:border-ink-800">
            {/* Analysis Engine */}
            <Field label="Analysis Engine" htmlFor="director-engine"
              hint={analysisEngine === 'intelligent' && ollamaStatus?.available
                ? `Ollama available · ${ollamaStatus.models.length} model${ollamaStatus.models.length !== 1 ? 's' : ''}`
                : 'Instant local analysis with optional AI enhancement'}>
              <div className="flex gap-2">
                <Select id="director-engine" value={analysisEngine}
                  onChange={(e) => setAnalysisEngine(e.target.value as AnalysisEngine)}>
                  <option value="auto">⚡ Instant + AI</option>
                  <option value="intelligent">🧠 AI Only</option>
                  <option value="deterministic">⚙️ Local Only</option>
                </Select>
                <div className="flex items-center">
                  {analysisEngine !== 'deterministic' && (
                    <span className={cn('inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs',
                      ollamaStatus?.available ? 'bg-meter-500/10 text-meter-600 dark:text-meter-400' : 'bg-rec-500/10 text-rec-600 dark:text-rec-400')}>
                      {ollamaStatus?.available ? <Globe className="h-3 w-3" /> : <Cpu className="h-3 w-3" />}
                      {ollamaStatus?.available ? 'Online' : 'Offline'}
                    </span>
                  )}
                </div>
              </div>
            </Field>

            {/* AI Enhancement Profile */}
            {analysisEngine !== 'deterministic' && ollamaStatus?.available && (
              <Field label="AI Enhancement" htmlFor="director-profile"
                hint={resolvedModel ? `Model: ${resolvedModel}` : 'No suitable model found'}>
                <Select id="director-profile" value={analysisProfile}
                  onChange={(e) => setAnalysisProfile(e.target.value as DirectorProfile)}>
                  <option value="fast">⚡ Fast</option>
                  <option value="balanced">⚖️ Balanced</option>
                  <option value="deep">🧠 Deep</option>
                </Select>
              </Field>
            )}

            {/* Advanced model override */}
            {analysisEngine !== 'deterministic' && ollamaStatus?.available && ollamaStatus.models.length > 1 && (
              <details className="group">
                <summary className="cursor-pointer text-xs text-ink-400 hover:text-ink-600 dark:text-paper-500 dark:hover:text-paper-300">
                  Advanced: Override model selection
                </summary>
                <div className="mt-2">
                  <Select id="director-model" value={selectedModel || ''} onChange={(e) => setSelectedModel(e.target.value)}>
                    <option value="">Auto (recommended for {analysisProfile})</option>
                    {ollamaStatus.models.map((m) => (<option key={m.name} value={m.name}>{m.name} ({m.parameterSize})</option>))}
                  </Select>
                </div>
              </details>
            )}

            {/* Preset selector */}
            <Field label="Delivery Preset" htmlFor="director-preset" hint="Or select Custom to write your own instructions">
              <PresetSelector value={selectedPreset.id} onChange={setSelectedPreset} />
            </Field>

            {selectedPreset.id === 'custom' && (
              <Field label="Custom Delivery Instructions" htmlFor="director-custom" hint="Describe how you want the narration delivered">
                <Textarea id="director-custom" value={customInstructions} onChange={(e) => setCustomInstructions(e.target.value)}
                  placeholder="Professional instructor. Clear and confident. Moderate pace..." className="min-h-20" />
              </Field>
            )}

            {selectedPreset.id !== 'custom' && <p className="text-xs text-ink-500 dark:text-paper-400">{selectedPreset.description}</p>}

            {/* Quality mode */}
            <Field label="Generation Quality" htmlFor="director-quality" hint="Fast Draft = quicker preview; Final Quality = best supported settings">
              <Select id="director-quality" value={quality} onChange={(e) => setQuality(e.target.value as 'fast' | 'balanced' | 'high')}>
                <option value="fast">Fast Draft</option>
                <option value="balanced">Balanced</option>
                <option value="high">Final Quality</option>
              </Select>
            </Field>

            {/* Error */}
            {denial && <DenialCard denial={denial} className="mb-3" />}
            {error && (
              <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
                <AlertCircle className="mr-1 inline h-3.5 w-3.5" aria-hidden />{error}
              </p>
            )}

            {/* Actions */}
            <div className="flex flex-wrap gap-2">
              <Button onClick={handleAnalyze} disabled={!script.trim() || status === 'analyzing'} loading={status === 'analyzing'}>
                <Wand2 className="h-4 w-4" aria-hidden />
                {plan ? 'Re-Analyze' : 'Analyze Delivery'}
              </Button>
              {plan && (
                <Button variant="secondary" onClick={handleReset}>
                  <RotateCcw className="h-4 w-4" aria-hidden />Reset
                </Button>
              )}
            </div>
          </div>
        )}
      </Card>

      {/* Delivery Plan */}
      {plan && (
        <>
          {/* Plan header with timing + AI enhancement */}
          <Card className="p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm">
                <Check className="h-4 w-4 text-meter-500" aria-hidden />
                <span className="font-medium">Plan Ready</span>
                {plan.analysisTimeMs !== undefined && (
                  <span className="text-xs text-ink-400 dark:text-paper-500">
                    in {formatDuration(plan.analysisTimeMs / 1000)}
                  </span>
                )}
              </div>

              {/* AI Enhancement section */}
              {analysisEngine !== 'deterministic' && ollamaStatus?.available && (
                <div className="flex items-center gap-2">
                  {enhanceStatus === 'idle' && !showAiResult && (
                    <Button variant="secondary" onClick={handleImproveWithAI} disabled={!script.trim()}>
                      <Sparkles className="h-3.5 w-3.5" aria-hidden />
                      Improve with AI
                    </Button>
                  )}

                  {(enhanceStatus === 'queued' || enhanceStatus === 'analyzing') && (
                    <div className="flex items-center gap-2">
                      <span className="flex items-center gap-1 text-xs text-signal-600 dark:text-signal-400">
                        <Sparkles className="h-3.5 w-3.5 animate-pulse" aria-hidden />
                        AI analyzing... {Math.round(enhanceElapsed / 1000)}s
                        {resolvedModel && <span className="opacity-60">({resolvedModel})</span>}
                      </span>
                      <Button variant="secondary" onClick={handleCancelEnhance} className="!px-2 !py-1">
                        <X className="h-3 w-3" />
                      </Button>
                    </div>
                  )}

                  {enhanceStatus === 'failed' && (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-rec-500">{enhanceError || 'AI failed'}</span>
                      <Button variant="secondary" onClick={handleImproveWithAI} className="!px-2 !py-1 !text-xs">
                        Retry
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* AI Enhancement Result */}
            {showAiResult && aiPlan && (
              <div className="mt-3 rounded-lg bg-signal-50 p-3 dark:bg-signal-900/20">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm text-signal-700 dark:text-signal-300">
                    <Sparkles className="h-4 w-4" aria-hidden />
                    <span className="font-medium">AI Enhancement Ready</span>
                    {aiPlan.analysisTimeMs !== undefined && (
                      <span className="text-xs opacity-70">({formatDuration(aiPlan.analysisTimeMs / 1000)} using {aiPlan.modelUsed ?? 'AI'})</span>
                    )}
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button onClick={handleUseAIPlan} className="!text-xs">
                    <ArrowRight className="h-3 w-3" aria-hidden />Use AI Plan
                  </Button>
                  <Button variant="secondary" onClick={handleComparePlans} className="!text-xs">
                    <GitCompare className="h-3 w-3" aria-hidden />Compare Plans
                  </Button>
                  <Button variant="secondary" onClick={handleKeepLocalPlan} className="!text-xs">
                    Keep Local Plan
                  </Button>
                </div>
              </div>
            )}
          </Card>

          <DeliveryPlanView
            plan={plan}
            status={status}
            onSegmentUpdate={handleSegmentUpdate}
            onSegmentGenerate={handleSegmentGenerate}
            onSegmentSplit={handleSegmentSplit}
            onSegmentMerge={handleSegmentMerge}
            comparePlan={comparePlan}
            showCompare={showCompare}
            onSelectPlan={(p) => { setPlan(p); setShowCompare(false); setComparePlan(null); }}
            engine={engine}
          />

          {/* Generate Full Narration */}
          <Card className="p-4">
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold">Generate Full Narration</h3>
                <span className="font-mono text-xs text-ink-400 dark:text-paper-500">
                  {generatedCount}/{totalSegments} segments generated
                </span>
              </div>

              {isGeneratingNarration && narrationJob && (
                <div className="flex flex-col gap-2">
                  <div className="h-2 overflow-hidden rounded-full bg-ink-200 dark:bg-ink-700">
                    <div className="h-full rounded-full bg-signal-500 transition-all duration-500"
                      style={{ width: `${Math.round((narrationJob.currentSegment / narrationJob.totalSegments) * 100)}%` }} />
                  </div>
                  <p className="font-mono text-xs text-ink-500 dark:text-paper-400">
                    {narrationJob.status === 'assembling' ? 'Assembling audio...' : `Generating segment ${narrationJob.currentSegment} of ${narrationJob.totalSegments}`}
                  </p>
                </div>
              )}

              <div className="flex gap-2">
                {!isGeneratingNarration ? (
                  <Button onClick={handleGenerateFullNarration} disabled={!voiceId || totalSegments === 0}>
                    <Play className="h-4 w-4" aria-hidden />Generate Full Narration
                  </Button>
                ) : (
                  <Button variant="secondary" onClick={handleCancelNarration}>Cancel</Button>
                )}
              </div>
            </div>
          </Card>

          {narrationResult && (
            <Card className="p-5">
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="flex items-center gap-2 font-display text-base font-semibold">Director Narration</h3>
                  <span className="font-mono text-xs text-ink-500 dark:text-paper-400">
                    {narrationResult.segmentCount} segments · {formatDuration(narrationResult.duration)}
                    {narrationResult.generationTimeMs > 0 && ` · generated in ${formatDuration(narrationResult.generationTimeMs / 1000)}`}
                  </span>
                </div>
                <p className="text-xs text-ink-500 dark:text-paper-400">
                  Voice: <strong className="text-ink-700 dark:text-paper-200">{narrationResult.voice}</strong>
                  {' · '}Preset: <strong className="text-ink-700 dark:text-paper-200">{narrationResult.preset}</strong>
                  {' · '}Quality: <strong className="text-ink-700 dark:text-paper-200">{narrationResult.quality}</strong>
                  {' · '}Engine: <strong className="text-ink-700 dark:text-paper-200">{narrationResult.engine}</strong>
                </p>
                {narrationResult.audioUrl && (
                  <AudioPlayer src={narrationResult.audioUrl} downloadUrl={`${narrationResult.audioUrl}&download=1`}
                    duration={narrationResult.duration} label="Director narration" />
                )}
                <div className="flex flex-wrap gap-2">
                  {narrationResult.audioUrl && (
                    <>
                      <a href={`${narrationResult.audioUrl}&download=1`} className="btn-secondary !py-1.5 !text-xs">
                        <Download className="h-4 w-4" aria-hidden />Download WAV
                      </a>
                      <a
                        href={`/editor/new?audio=${encodeURIComponent(narrationResult.audioUrl)}`}
                        title="Open the assembled narration in the audio editor"
                        className="btn-secondary !py-1.5 !text-xs"
                      >
                        <Scissors className="h-4 w-4" aria-hidden />Open in Audio Editor
                      </a>
                    </>
                  )}
                </div>
              </div>
            </Card>
          )}

          {narrationResult && narrationResult.audioUrl && (
            <NarrationMasteringPanel jobId={narrationJobId ?? ''} rawAudioUrl={narrationResult.audioUrl} />
          )}
        </>
      )}
    </div>
  );
}

type AnalysisEngine = 'auto' | 'intelligent' | 'deterministic';
