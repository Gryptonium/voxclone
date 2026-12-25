'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ArrowLeftRight,
  ChevronLeft,
  Clock,
  Download,
  Eraser,
  Gauge,
  History as HistoryIcon,
  Maximize,
  Minus,
  Pause,
  Play,
  Plus,
  Redo2,
  Save,
  Scissors,
  SkipBack,
  SkipForward,
  Sparkles,
  Square,
  TrendingDown,
  TrendingUp,
  Undo2,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api, apiResponse, ApiClientError, useApi } from '@/lib/client';
import {
  type AudioClip,
  amplifyClip,
  clipDuration,
  clipToWav,
  deleteRegion,
  fadeRegion,
  formatTimecode,
  normalizeClip,
  reverseRegion,
  silenceRegion,
  speedClip,
  tempoClip,
  toAudioBuffer,
  toClip,
  trimClip,
} from '@/lib/audio-editing';
import { WaveformEditor, type EditorView, type FadeDraft } from '@/components/waveform-editor';
import { Badge, Button, Card, EmptyState, FullPageLoader, Select, cn } from '@/components/ui';
import { useToast } from '@/components/toast';
import { capHistory, type HistoryEntry } from '@/lib/edit-history';
import { deliverySummaryRows } from '@/components/delivery-badges';

interface GenRow {
  id: string;
  text: string;
  status: string;
  outputFormat: string;
  durationSeconds: number;
  providerName: string;
  voiceProfileName: string | null;
  createdAt: string;
  parentGenerationId: string | null;
  speed: number;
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
}

const PRESET_SPEEDS = [0.5, 0.75, 1.25, 1.5, 2];
const GAIN_STEPS: Array<{ label: string; factor: number; short: string }> = [
  { label: 'Gain +6 dB', factor: 2, short: '6 dB' },
  { label: 'Gain +3 dB', factor: 1.41, short: '3 dB' },
  { label: 'Gain −3 dB', factor: 0.71, short: '3 dB' },
  { label: 'Gain −6 dB', factor: 0.5, short: '6 dB' },
];



export default function EditorPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const { toast } = useToast();

  const { data: genData, loading: genLoading, error: genError } = useApi<{ generation: GenRow; estimate?: unknown }>(
    `/api/generations/${id}`
  );
  const gen = genData?.generation;

  // ---- clip state ---------------------------------------------------------
  const [clip, setClip] = useState<AudioClip | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Linear edit history: every entry is a clip snapshot + the operation label
  // that produced it. `cursor` points at the current state; entries before it
  // are undoable, entries after it are redoable, and clicking any entry in
  // the history panel jumps straight to it.
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [cursor, setCursor] = useState(0);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [view, setView] = useState<EditorView>({ start: 0, end: 1 });
  // Fade handle being dragged/positioned: previews the fade region on the
  // waveform and is committed (as a history edit) on release / Enter.
  const [fadeDraft, setFadeDraft] = useState<FadeDraft | null>(null);

  // ---- playback state -----------------------------------------------------
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [loopSelection, setLoopSelection] = useState(false);
  const [saving, setSaving] = useState(false);
  const [converting, setConverting] = useState(false);
  const [saveFormat, setSaveFormat] = useState<'wav' | 'mp3'>('wav');
  const [savedId, setSavedId] = useState<string | null>(null);

  const clipRef = useRef<AudioClip | null>(null);
  clipRef.current = clip;
  const historyRef = useRef(history);
  historyRef.current = history;
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const loopRef = useRef(loopSelection);
  loopRef.current = loopSelection;
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const clockRef = useRef<number | null>(null);
  const playingRef = useRef(false);
  const playheadRef = useRef(0);
  playheadRef.current = playhead;

  // ---- load audio ---------------------------------------------------------
  useEffect(() => {
    if (!gen || gen.status !== 'complete') return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/generations/${id}/audio`, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const arrayBuf = await res.arrayBuffer();
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) throw new Error('Web Audio is not available in this browser.');
        const ctx: AudioContext = new Ctor();
        const decoded = await ctx.decodeAudioData(arrayBuf);
        void ctx.close().catch(() => undefined);
        if (!cancelled) {
          const c = toClip(decoded);
          setClip(c);
          setHistory([{ clip: c, label: 'Original audio' }]);
          setCursor(0);
          setView({ start: 0, end: clipDuration(c) });
        }
      } catch {
        if (!cancelled) setLoadError('Could not load this audio for editing. The file may be unavailable or unsupported by your browser.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, gen]);

  // A new (or cleared) selection invalidates any in-progress fade draft.
  useEffect(() => {
    setFadeDraft(null);
  }, [selection]);

  // ---- playback -----------------------------------------------------------
  const getCtx = useCallback((): AudioContext => {
    if (!audioCtxRef.current) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      audioCtxRef.current = new Ctor();
    }
    return audioCtxRef.current;
  }, []);

  const stopSource = useCallback(() => {
    if (sourceRef.current) {
      try {
        sourceRef.current.stop();
      } catch {
        // already stopped
      }
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }
    if (clockRef.current !== null) {
      window.clearInterval(clockRef.current);
      clockRef.current = null;
    }
    playingRef.current = false;
    setPlaying(false);
  }, []);

  const playFrom = useCallback(
    (offset: number) => {
      const c = clipRef.current;
      if (!c) return;
      const ctx = getCtx();
      void ctx.resume();
      stopSource();
      const src = ctx.createBufferSource();
      src.buffer = toAudioBuffer(c, ctx) as AudioBuffer;
      src.connect(ctx.destination);
      src.start(0, offset);
      sourceRef.current = src;
      playheadRef.current = offset;
      setPlayhead(offset);
      playingRef.current = true;
      setPlaying(true);
      const startedAt = ctx.currentTime - offset;
      const dur = clipDuration(c);
      clockRef.current = window.setInterval(() => {
        const t = ctx.currentTime - startedAt;
        const sel = selectionRef.current;
        if (sel && loopRef.current && sel.end > sel.start && t >= sel.end) {
          playFrom(sel.start);
          return;
        }
        if (t >= dur) {
          stopSource();
          playheadRef.current = 0;
          setPlayhead(0);
          return;
        }
        playheadRef.current = t;
        setPlayhead(t);
      }, 100);
    },
    [getCtx, stopSource]
  );

  const togglePlay = useCallback(() => {
    if (!clipRef.current) return;
    if (playingRef.current) {
      stopSource();
      return;
    }
    let start = playheadRef.current;
    const sel = selectionRef.current;
    if (sel && sel.end > sel.start && (start < sel.start || start >= sel.end)) start = sel.start;
    playFrom(start);
  }, [playFrom, stopSource]);

  const stop = useCallback(() => {
    stopSource();
    playheadRef.current = 0;
    setPlayhead(0);
  }, [stopSource]);

  const seek = useCallback(
    (t: number) => {
      const c = clipRef.current;
      if (!c) return;
      const clamped = Math.max(0, Math.min(clipDuration(c), t));
      playheadRef.current = clamped;
      setPlayhead(clamped);
      if (playingRef.current) playFrom(clamped);
    },
    [playFrom]
  );

  const nudge = useCallback(
    (delta: number) => {
      seek(playheadRef.current + delta);
    },
    [seek]
  );

  // ---- edits --------------------------------------------------------------
  /** Swap to a different history state: reset transport, playhead and view. */
  const applyState = useCallback(
    (c: AudioClip) => {
      setClip(c);
      stopSource();
      playheadRef.current = 0;
      setPlayhead(0);
      setView({ start: 0, end: clipDuration(c) });
      setSelection(null);
    },
    [stopSource]
  );

  const applyEdit = useCallback(
    (op: (c: AudioClip) => AudioClip, label: string) => {
      const c = clipRef.current;
      if (!c) return;
      const next = op(c);
      // Truncate the redo tail, append the new state, then enforce the caps.
      const base = historyRef.current.slice(0, cursorRef.current + 1);
      const { history: capped, cursor: cappedCursor } = capHistory(
        [...base, { clip: next, label }],
        cursorRef.current + 1
      );
      setHistory(capped);
      setCursor(cappedCursor);
      applyState(next);
    },
    [applyState]
  );

  const undoEdit = useCallback(() => {
    const idx = cursorRef.current - 1;
    if (idx < 0) return;
    setCursor(idx);
    applyState(historyRef.current[idx]!.clip);
  }, [applyState]);

  const redoEdit = useCallback(() => {
    const idx = cursorRef.current + 1;
    if (idx >= historyRef.current.length) return;
    setCursor(idx);
    applyState(historyRef.current[idx]!.clip);
  }, [applyState]);

  /** Jump straight to any state in the history (used by the panel). */
  const jumpTo = useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(historyRef.current.length - 1, idx));
      if (clamped === cursorRef.current) return;
      setCursor(clamped);
      applyState(historyRef.current[clamped]!.clip);
    },
    [applyState]
  );

  const selectAll = useCallback(() => {
    const c = clipRef.current;
    if (!c) return;
    setSelection({ start: 0, end: clipDuration(c) });
  }, []);

  const clearSelection = useCallback(() => setSelection(null), []);

  /** Selection-required ops: no-op with a hint when nothing is selected. */
  const withSelection = useCallback(
    (label: string, op: (sel: { start: number; end: number }) => (c: AudioClip) => AudioClip) => {
      const sel = selectionRef.current;
      if (!sel || sel.end - sel.start < 0.001) {
        toast('info', `Select a region first (drag on the waveform), then use ${label}.`);
        return;
      }
      applyEdit(op(sel), label);
    },
    [applyEdit, toast]
  );

  const deleteSelection = useCallback(() => withSelection('Delete selection', (s) => (c) => deleteRegion(c, s.start, s.end)), [withSelection]);
  const trimSelection = useCallback(() => withSelection('Trim to selection', (s) => (c) => trimClip(c, s.start, s.end)), [withSelection]);
  const silenceSelection = useCallback(() => withSelection('Silence selection', (s) => (c) => silenceRegion(c, s.start, s.end)), [withSelection]);
  const reverseSelection = useCallback(() => withSelection('Reverse selection', (s) => (c) => reverseRegion(c, s.start, s.end)), [withSelection]);
  const fadeIn = useCallback(
    () => withSelection('Fade in selection', (s) => (c) => fadeRegion(c, s.start, s.end, 'in')),
    [withSelection]
  );
  const fadeOut = useCallback(
    () => withSelection('Fade out selection', (s) => (c) => fadeRegion(c, s.start, s.end, 'out')),
    [withSelection]
  );

  // ---- fade handles -------------------------------------------------------
  const handleFadeDraftChange = useCallback((kind: 'in' | 'out', position: number) => {
    const sel = selectionRef.current;
    if (!sel || sel.end - sel.start <= 0.001) return;
    setFadeDraft({ kind, position: Math.max(sel.start, Math.min(sel.end, position)) });
  }, []);

  const handleFadeDraftCommit = useCallback(
    (kind: 'in' | 'out', position: number) => {
      const sel = selectionRef.current;
      setFadeDraft(null);
      if (!sel || sel.end - sel.start <= 0.001) return;
      const pos = Math.max(sel.start, Math.min(sel.end, position));
      const region = kind === 'in' ? { start: sel.start, end: pos } : { start: pos, end: sel.end };
      if (region.end - region.start < 0.001) return;
      applyEdit(
        (c) => fadeRegion(c, region.start, region.end, kind),
        `Fade ${kind} ${formatTimecode(region.start)}–${formatTimecode(region.end)}`
      );
    },
    [applyEdit]
  );

  const handleFadeDraftCancel = useCallback(() => setFadeDraft(null), []);

  const wholeClipFade = useCallback(
    (kind: 'in' | 'out') => {
      const c = clipRef.current;
      if (!c) return;
      const sel = selectionRef.current;
      if (sel && sel.end - sel.start > 0.001) {
        applyEdit(
          (clip) => fadeRegion(clip, sel.start, sel.end, kind),
          `Fade ${kind} ${formatTimecode(sel.start)}–${formatTimecode(sel.end)}`
        );
      } else {
        applyEdit((clip) => fadeRegion(clip, 0, clipDuration(clip), kind), `Fade ${kind} (whole clip)`);
      }
    },
    [applyEdit]
  );

  const zoomBy = useCallback(
    (factor: number) => {
      const c = clipRef.current;
      const dur = c ? clipDuration(c) : 1;
      const oldRange = Math.max(1e-3, view.end - view.start);
      const newRange = Math.min(dur, Math.max(0.2, oldRange * factor));
      const inView = playhead >= view.start && playhead <= view.end;
      const anchor = inView ? playhead : view.start + oldRange / 2;
      let start = anchor - ((anchor - view.start) / oldRange) * newRange;
      start = Math.max(0, Math.min(dur - newRange, start));
      setView({ start, end: start + newRange });
    },
    [playhead, view]
  );

  const zoomFit = useCallback(() => {
    const c = clipRef.current;
    if (!c) return;
    setView({ start: 0, end: clipDuration(c) });
  }, []);

  // ---- export / save ------------------------------------------------------
  const downloadEdited = useCallback(
    async (format: 'wav' | 'mp3') => {
      const c = clipRef.current;
      if (!c) return;
      if (format === 'wav') {
        // WAV is encoded entirely in the browser.
        const blob = clipToWav(c);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `voxclone-edited-${id.slice(0, 8)}.wav`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        toast('success', 'Downloading the edited audio as WAV.');
        return;
      }
      // MP3 is transcoded server-side with FFmpeg (AI-disclosure ID3 embedded).
      setConverting(true);
      try {
        const blob = clipToWav(c);
        const res = await apiResponse(`/api/generations/${id}/edit?format=mp3&download=1`, {
          method: 'POST',
          raw: blob,
          contentType: 'audio/wav',
        });
        const mp3 = await res.blob();
        const url = URL.createObjectURL(mp3);
        const a = document.createElement('a');
        a.href = url;
        a.download = `voxclone-edited-${id.slice(0, 8)}.mp3`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        toast('success', 'Downloading the edited audio as MP3.');
      } catch (err) {
        toast(
          'error',
          err instanceof ApiClientError ? err.message : 'MP3 conversion failed — is FFmpeg installed on the server?'
        );
      } finally {
        setConverting(false);
      }
    },
    [id, toast]
  );

  const saveToLibrary = useCallback(async () => {
    const c = clipRef.current;
    if (!c) return;
    setSaving(true);
    try {
      const blob = clipToWav(c);
      const res = await api<{ generation: GenRow }>(`/api/generations/${id}/edit?format=${saveFormat}`, {
        method: 'POST',
        raw: blob,
        contentType: 'audio/wav',
      });
      setSavedId(res.generation.id);
      toast('success', `Edited audio saved to your library as ${saveFormat.toUpperCase()}.`);
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not save the edited audio.');
    } finally {
      setSaving(false);
    }
  }, [id, saveFormat, toast]);

  // ---- keyboard shortcuts -------------------------------------------------
  const togglePlayRef = useRef(togglePlay);
  togglePlayRef.current = togglePlay;
  const undoRef = useRef(undoEdit);
  undoRef.current = undoEdit;
  const redoRef = useRef(redoEdit);
  redoRef.current = redoEdit;
  const selectAllRef = useRef(selectAll);
  selectAllRef.current = selectAll;
  const deleteSelRef = useRef(deleteSelection);
  deleteSelRef.current = deleteSelection;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isFormField = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable));
      const mod = e.ctrlKey || e.metaKey;
      // Global shortcuts stay global (works even while a control is focused).
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redoRef.current();
        else undoRef.current();
        return;
      }
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        selectAllRef.current();
        return;
      }
      if (isFormField) return;
      // A focused button (e.g. a fade handle) owns its bare keys — Space on
      // a fade handle commits the fade rather than toggling playback.
      if (target && target.tagName === 'BUTTON') return;
      if (e.key === ' ') {
        e.preventDefault();
        togglePlayRef.current();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      if (clockRef.current !== null) window.clearInterval(clockRef.current);
      if (sourceRef.current) {
        try {
          sourceRef.current.stop();
        } catch {
          // already stopped
        }
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => undefined);
      }
    };
  }, []);

  // ---- render -------------------------------------------------------------
  if (genLoading) return <FullPageLoader label="Loading the audio editor…" />;
  if (genError || !gen) {
    return (
      <EmptyState
        icon={<Scissors className="h-10 w-10" aria-hidden />}
        title="Audio editor unavailable"
        description={genError ? genError.message : 'This generation does not exist.'}
        action={
          <Link href="/history" className="btn-secondary">
            Back to history
          </Link>
        }
      />
    );
  }
  if (gen.status !== 'complete') {
    return (
      <EmptyState
        icon={<Scissors className="h-10 w-10" aria-hidden />}
        title="Nothing to edit yet"
        description="This generation has not finished synthesizing. Wait for it to complete, then open the editor."
        action={
          <Link href="/history" className="btn-secondary">
            Back to history
          </Link>
        }
      />
    );
  }

  const duration = clip ? clipDuration(clip) : gen.durationSeconds;
  // The current state differs from the original clip (cursor moved off 0),
  // regardless of whether the user then undid some steps.
  const dirty = cursor > 0;
  const selInfo =
    selection && selection.end - selection.start > 0.001
      ? `${formatTimecode(selection.start)} – ${formatTimecode(selection.end)}`
      : null;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/history"
          className="inline-flex items-center gap-1 font-mono text-xs uppercase tracking-[0.14em] text-signal-600 hover:underline dark:text-signal-400"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
          Back to history
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Audio editor</h1>
          {gen.parentGenerationId && <Badge tone="amber">Edited</Badge>}
          {dirty && <Badge tone="blue">Unsaved changes</Badge>}
        </div>
        <p className="mt-1 max-w-2xl text-sm text-ink-500 dark:text-paper-400">
          {gen.text.length > 220 ? `${gen.text.slice(0, 220)}…` : gen.text}
        </p>
      </div>

      {(() => {
        const deliveryRows = deliverySummaryRows(gen);
        return deliveryRows.length > 0 || gen.deliveryInstructions ? (
          <Card className="flex flex-col gap-3 p-5">
            <h2 className="flex items-center gap-2 font-display text-sm font-semibold tracking-tight text-ink-900 dark:text-paper-50">
              <Sparkles className="h-4 w-4 text-signal-500" aria-hidden />
              Delivery settings used
            </h2>
            {gen.deliveryInstructions && (
              <p className="rounded-lg bg-ink-50 px-3 py-2 text-sm italic text-ink-600 dark:bg-ink-900/40 dark:text-paper-300">
                “{gen.deliveryInstructions}”
              </p>
            )}
            {deliveryRows.length > 0 ? (
              <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-3">
                {deliveryRows.map(([label, value]) => (
                  <div key={label}>
                    <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-400 dark:text-paper-500">
                      {label}
                    </dt>
                    <dd className="mt-0.5 font-medium">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-sm text-ink-500 dark:text-paper-400">
                None of these instructions mapped to a supported control — see the live preview guidance in the studio.
              </p>
            )}
          </Card>
        ) : null;
      })()}

      {loadError ? (
        <EmptyState
          icon={<VolumeX className="h-10 w-10" aria-hidden />}
          title="Could not load the audio"
          description={loadError}
          action={
            <Link href="/history" className="btn-secondary">
              Back to history
            </Link>
          }
        />
      ) : !clip ? (
        <FullPageLoader label="Decoding audio…" />
      ) : (
        <>
          {/* Waveform + transport */}
          <Card className="flex flex-col gap-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => void zoomBy(0.5)} aria-label="Zoom in" disabled={!clip}>
                  <ZoomIn className="h-4 w-4" aria-hidden />
                </Button>
                <Button variant="ghost" size="sm" onClick={() => void zoomBy(2)} aria-label="Zoom out" disabled={!clip}>
                  <ZoomOut className="h-4 w-4" aria-hidden />
                </Button>
                <Button variant="ghost" size="sm" onClick={zoomFit} aria-label="Fit entire clip" disabled={!clip}>
                  <Maximize className="h-4 w-4" aria-hidden />
                </Button>
              </div>
              <span className="font-mono text-xs text-ink-500 dark:text-paper-400">
                {formatTimecode(playhead)} / {formatTimecode(duration)} · {formatTimecode(view.start)}–{formatTimecode(view.end)} view
              </span>
            </div>

            <WaveformEditor
              clip={clip}
              playhead={playhead}
              selection={selection}
              view={view}
              fadeDraft={fadeDraft}
              onFadeDraftChange={handleFadeDraftChange}
              onFadeDraftCommit={handleFadeDraftCommit}
              onFadeDraftCancel={handleFadeDraftCancel}
              onSeek={seek}
              onSelect={(s, e) => setSelection(e > s ? { start: s, end: e } : null)}
              onSelectAll={selectAll}
            />

            {selInfo && (
              <p role="status" className="text-center font-mono text-[11px] text-ink-400 dark:text-paper-500">
                {fadeDraft && selection ? (
                  <>
                    Fade {fadeDraft.kind === 'in' ? 'in' : 'out'}{' '}
                    {fadeDraft.kind === 'in'
                      ? `${formatTimecode(selection.start)}–${formatTimecode(fadeDraft.position)}`
                      : `${formatTimecode(fadeDraft.position)}–${formatTimecode(selection.end)}`}{' '}
                    · Enter to apply, Esc to cancel
                  </>
                ) : (
                  <>Drag the fade handles at the selection edges, or Tab to a handle and use arrow keys + Enter</>
                )}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => nudge(-5)} aria-label="Back 5 seconds" disabled={!clip}>
                <SkipBack className="h-4 w-4" aria-hidden />
                5s
              </Button>
              <Button variant="secondary" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} disabled={!clip}>
                {playing ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
                {playing ? 'Pause' : 'Play'}
              </Button>
              <Button variant="ghost" size="sm" onClick={stop} aria-label="Stop" disabled={!clip}>
                <Square className="h-4 w-4" aria-hidden />
              </Button>
              <Button variant="ghost" size="sm" onClick={() => nudge(5)} aria-label="Forward 5 seconds" disabled={!clip}>
                5s
                <SkipForward className="h-4 w-4" aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLoopSelection((l) => !l)}
                disabled={!clip}
                aria-pressed={loopSelection}
                title="Loop the selected region"
              >
                <RepeatIcon active={loopSelection} />
                A–B loop
              </Button>
            </div>
            <p className="text-center font-mono text-[11px] text-ink-400 dark:text-paper-500">
              Space play/pause · drag to select · double-click select all · ⌫ delete selection · ⌘/Ctrl+Z undo
            </p>
          </Card>

          {/* Tools */}
          <Card className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-sm font-semibold tracking-tight text-ink-900 dark:text-paper-50">
                Editing tools
              </h2>
              <div className="flex items-center gap-2 font-mono text-xs text-ink-500 dark:text-paper-400">
                {selInfo ? (
                  <>
                    <Badge tone="amber">Selection {selInfo}</Badge>
                    <Button variant="ghost" size="sm" onClick={clearSelection}>
                      Clear
                    </Button>
                  </>
                ) : (
                  <span className="text-ink-400 dark:text-paper-500">No selection — drag on the waveform to select</span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="w-24 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-500 dark:text-paper-400">
                Region
              </span>
              <Button variant="ghost" size="sm" onClick={trimSelection}>
                <Scissors className="h-4 w-4" aria-hidden /> Trim to selection
              </Button>
              <Button variant="ghost" size="sm" onClick={deleteSelection}>
                <Eraser className="h-4 w-4" aria-hidden /> Delete
              </Button>
              <Button variant="ghost" size="sm" onClick={silenceSelection}>
                <VolumeX className="h-4 w-4" aria-hidden /> Silence
              </Button>
              <Button variant="ghost" size="sm" onClick={reverseSelection}>
                <ArrowLeftRight className="h-4 w-4" aria-hidden /> Reverse
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="w-24 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-500 dark:text-paper-400">
                Fades
              </span>
              <Button variant="ghost" size="sm" onClick={() => wholeClipFade('in')}>
                <TrendingUp className="h-4 w-4" aria-hidden /> Fade in
              </Button>
              <Button variant="ghost" size="sm" onClick={() => wholeClipFade('out')}>
                <TrendingDown className="h-4 w-4" aria-hidden /> Fade out
              </Button>
              <span className="ml-2 font-mono text-[11px] text-ink-400 dark:text-paper-500">
                Applies to the selection, or the whole clip when nothing is selected
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="w-24 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-500 dark:text-paper-400">
                Level
              </span>
              {GAIN_STEPS.map((s) => (
                <Button key={s.label} variant="ghost" size="sm" onClick={() => applyEdit((c) => amplifyClip(c, s.factor), s.label)}>
                  {s.factor >= 1 ? (
                    <Plus className="h-4 w-4" aria-hidden />
                  ) : (
                    <Minus className="h-4 w-4" aria-hidden />
                  )}
                  {s.short}
                </Button>
              ))}
              <Button variant="ghost" size="sm" onClick={() => applyEdit(normalizeClip, 'Normalize')}>
                <Volume2 className="h-4 w-4" aria-hidden /> Normalize
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="flex w-24 items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-500 dark:text-paper-400">
                <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
                Tempo
              </span>
              {PRESET_SPEEDS.map((s) => (
                <Button key={s} variant="ghost" size="sm" onClick={() => applyEdit((c) => tempoClip(c, s), `Tempo ${s}×`)}>
                  {s}×
                </Button>
              ))}
              <span className="ml-2 font-mono text-[11px] text-ink-400 dark:text-paper-500">
                Time-stretch — pitch preserved (WSOLA)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="flex w-24 items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-500 dark:text-paper-400">
                <Gauge className="h-3.5 w-3.5 shrink-0" aria-hidden />
                Speed
              </span>
              {PRESET_SPEEDS.map((s) => (
                <Button key={s} variant="ghost" size="sm" onClick={() => applyEdit((c) => speedClip(c, s), `Speed ${s}×`)}>
                  {s}×
                </Button>
              ))}
              <span className="ml-2 font-mono text-[11px] text-ink-400 dark:text-paper-500">
                Resamples — pitch shifts with speed (like Audacity&apos;s Change Speed)
              </span>
            </div>

          </Card>

          {/* Edit history */}
          <Card className="flex flex-col gap-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="flex items-center gap-2 font-display text-sm font-semibold tracking-tight text-ink-900 dark:text-paper-50">
                <HistoryIcon className="h-4 w-4 text-signal-500" aria-hidden />
                History
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={undoEdit} disabled={cursor === 0} aria-label="Undo last edit">
                  <Undo2 className="h-4 w-4" aria-hidden /> Undo
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={redoEdit}
                  disabled={cursor >= history.length - 1}
                  aria-label="Redo next edit"
                >
                  <Redo2 className="h-4 w-4" aria-hidden /> Redo
                </Button>
                <Button variant="ghost" size="sm" onClick={selectAll}>
                  Select all
                </Button>
              </div>
            </div>
            <ol className="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-lg border border-ink-200 p-2 dark:border-ink-800">
              {history.map((_entry, i) => {
                const idx = history.length - 1 - i; // newest first
                const entry = history[idx]!;
                const isCurrent = idx === cursor;
                const isRedoable = idx > cursor;
                return (
                  <li key={idx}>
                    <button
                      type="button"
                      onClick={() => jumpTo(idx)}
                      disabled={isCurrent}
                      aria-current={isCurrent ? 'step' : undefined}
                      title={isCurrent ? 'Current state' : isRedoable ? 'Redo to this state' : 'Undo to this state'}
                      className={cn(
                        'flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm transition',
                        isCurrent
                          ? 'bg-signal-500/15 font-medium text-ink-900 ring-1 ring-signal-500/40 dark:text-paper-50'
                          : isRedoable
                            ? 'text-ink-400 hover:bg-ink-100 dark:text-paper-500 dark:hover:bg-ink-800'
                            : 'text-ink-600 hover:bg-ink-100 dark:text-paper-300 dark:hover:bg-ink-800'
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            'h-1.5 w-1.5 shrink-0 rounded-full',
                            isCurrent ? 'bg-signal-500' : 'bg-ink-300 dark:bg-ink-600'
                          )}
                          aria-hidden
                        />
                        <span className="truncate">
                          <span className="mr-1.5 font-mono text-[10px] text-ink-400 dark:text-paper-500">{idx + 1}</span>
                          {entry.label}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-ink-400 dark:text-paper-500">
                        {formatTimecode(clipDuration(entry.clip))}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
            <p className="font-mono text-[11px] text-ink-400 dark:text-paper-500">
              Click any entry to jump to that state — newer edits appear above the highlighted current one (⌘/Ctrl+Z undo,
              ⇧⌘/Ctrl+Z redo)
            </p>
          </Card>

          {/* Export / save */}
          <Card className="flex flex-col gap-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="font-mono text-xs text-ink-500 dark:text-paper-400">
                Edited duration: {formatTimecode(duration)}
                {Math.abs(duration - gen.durationSeconds) > 0.05 && (
                  <span className="text-ink-400 dark:text-paper-500"> (original {formatTimecode(gen.durationSeconds)})</span>
                )}
                {savedId && (
                  <span className="ml-3 text-meter-700 dark:text-meter-300">
                    Saved —{' '}
                    <Link href="/history" className="underline underline-offset-2">
                      view in history
                    </Link>
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1 rounded-lg border border-ink-200 p-1 dark:border-ink-700">
                  <span className="px-1 font-mono text-[10px] uppercase tracking-[0.12em] text-ink-400 dark:text-paper-500">
                    Download
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => void downloadEdited('wav')} disabled={!clip} aria-label="Download edited audio as WAV">
                    <Download className="h-4 w-4" aria-hidden /> WAV
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void downloadEdited('mp3')}
                    loading={converting}
                    disabled={!clip}
                    aria-label="Download edited audio as MP3"
                  >
                    <Download className="h-4 w-4" aria-hidden /> MP3
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <Select
                    value={saveFormat}
                    onChange={(e) => setSaveFormat(e.target.value as 'wav' | 'mp3')}
                    aria-label="Save format"
                    className="h-9 w-24 !py-1 text-xs"
                  >
                    <option value="wav">WAV</option>
                    <option value="mp3">MP3</option>
                  </Select>
                  <Button onClick={() => void saveToLibrary()} loading={saving} disabled={!clip}>
                    <Save className="h-4 w-4" aria-hidden /> Save to library
                  </Button>
                </div>
              </div>
            </div>
            <p className="font-mono text-[11px] text-ink-400 dark:text-paper-500">
              Saved edits appear in history as new entries marked <Badge tone="amber">Edited</Badge> and keep the AI-generated
              disclosure labeling. WAV is uncompressed 16-bit PCM; MP3 is transcoded server-side with FFmpeg (AI-disclosure
              ID3 metadata embedded).
            </p>
          </Card>
        </>
      )}
    </div>
  );
}

function RepeatIcon({ active }: { active: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`h-4 w-4 ${active ? 'text-signal-600 dark:text-signal-400' : ''}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="m17 2 4 4-4 4" />
      <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <path d="m7 22-4-4 4-4" />
      <path d="M21 13v1a4 4 0 0 1-4 4H3" />
    </svg>
  );
}
