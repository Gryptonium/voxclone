'use client';

/**
 * Literal /editor/new route — Director narration handoff (P1 recovery).
 *
 * Takes precedence over the dynamic /editor/[id] segment, so the Director's
 * "Open in Audio Editor" link no longer falls into the Generation editor with
 * id="new" (which 404s because Director narrations are not Generation rows).
 *
 * Input contract (validated by src/lib/editor-handoff.ts):
 *   /editor/new?audio=/api/storage?k=…&uid=…&exp=…&sig=…
 *
 * The `audio` parameter must be a same-origin signed /api/storage URL as
 * produced by buildSignedUrl for the assembled Director narration. The signed
 * token itself is verified server-side by /api/storage (HMAC over storage
 * key + user id + expiry, plus a same-session check), so this page performs
 * no filesystem or URL tricks: an invalid, foreign, or expired token simply
 * fails the fetch with a clear error. There is no Generation row here — save
 * to library / server-side MP3 are intentionally not offered for handoff
 * sessions; WAV export is done entirely client-side.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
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
import { Badge, Button, Card, EmptyState, FullPageLoader, cn } from '@/components/ui';
import { useToast } from '@/components/toast';
import { capHistory, type HistoryEntry } from '@/lib/edit-history';
import { audioUrlPath, parseEditorHandoffParams } from '@/lib/editor-handoff';

const PRESET_SPEEDS = [0.5, 0.75, 1.25, 1.5, 2];
const GAIN_STEPS: Array<{ label: string; factor: number; short: string }> = [
  { label: 'Gain +6 dB', factor: 2, short: '6 dB' },
  { label: 'Gain +3 dB', factor: 1.41, short: '3 dB' },
  { label: 'Gain −3 dB', factor: 0.71, short: '3 dB' },
  { label: 'Gain −6 dB', factor: 0.5, short: '6 dB' },
];

export default function EditorNewPage() {
  const searchParams = useSearchParams();
  const { toast } = useToast();

  // Parsed once per query-string change; missing/invalid input renders the
  // truthful error state below (no navigation, no guessing, no "new" id).
  const handoff = parseEditorHandoffParams(searchParams);

  const [clip, setClip] = useState<AudioClip | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [cursor, setCursor] = useState(0);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [view, setView] = useState<EditorView>({ start: 0, end: 1 });
  const [fadeDraft, setFadeDraft] = useState<FadeDraft | null>(null);

  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [loopSelection, setLoopSelection] = useState(false);
  const [downloading, setDownloading] = useState(false);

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
    if (!handoff.ok) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(audioUrlPath(handoff.value.audio), { credentials: 'same-origin' });
        if (res.status === 403) {
          throw new Error('This narration link is invalid or has expired. Re-open it from the Director panel.');
        }
        if (res.status === 404) {
          throw new Error('The narration audio could not be found. It may have been removed — regenerate it in the Director.');
        }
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
          setHistory([{ clip: c, label: 'Director narration (original)' }]);
          setCursor(0);
          setView({ start: 0, end: clipDuration(c) });
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error && err.message
              ? err.message
              : 'Could not load this narration for editing. The file may be unavailable or unsupported by your browser.'
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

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

  // ---- export -------------------------------------------------------------
  // Director narrations are not Generation rows, so there is no server-side
  // save target or FFmpeg MP3 transcode here. Client-side WAV export keeps
  // the handoff honest and avoids fabricating a Generation id.
  const downloadEdited = useCallback(() => {
    const c = clipRef.current;
    if (!c) return;
    setDownloading(true);
    try {
      const blob = clipToWav(c);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `voxclone-director-edited-${new Date().toISOString().slice(0, 10)}.wav`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast('success', 'Downloading the edited narration as WAV.');
    } finally {
      setDownloading(false);
    }
  }, [toast]);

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
  if (!handoff.ok) {
    return (
      <EmptyState
        icon={<Scissors className="h-10 w-10" aria-hidden />}
        title="Nothing to edit yet"
        description={
          handoff.reason === 'missing'
            ? 'This editor entry is for Director narrations. Open it from the Director panel after generating a full narration.'
            : 'The editor handoff link is malformed. Open the narration again from the Director panel.'
        }
        action={
          <Link href="/studio" className="btn-secondary">
            Back to the studio
          </Link>
        }
      />
    );
  }

  const dirty = cursor > 0;
  const selInfo =
    selection && selection.end - selection.start > 0.001
      ? `${formatTimecode(selection.start)} – ${formatTimecode(selection.end)}`
      : null;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/studio"
          className="inline-flex items-center gap-1 font-mono text-xs uppercase tracking-[0.14em] text-signal-600 hover:underline dark:text-signal-400"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
          Back to the studio
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Audio editor</h1>
          <Badge tone="blue">Director narration</Badge>
          {dirty && <Badge tone="amber">Unsaved changes</Badge>}
        </div>
        <p className="mt-1 max-w-2xl text-sm text-ink-500 dark:text-paper-400">
          Editing the assembled Director narration. Edits are preview-only until you download — this narration is not part
          of your generation library.
        </p>
      </div>

      {loadError ? (
        <EmptyState
          icon={<VolumeX className="h-10 w-10" aria-hidden />}
          title="Could not load the narration"
          description={loadError}
          action={
            <Link href="/studio" className="btn-secondary">
              Back to the studio
            </Link>
          }
        />
      ) : !clip ? (
        <FullPageLoader label="Decoding narration audio…" />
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
                {formatTimecode(playhead)} / {formatTimecode(clipDuration(clip))} · {formatTimecode(view.start)}–
                {formatTimecode(view.end)} view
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

          {/* Export */}
          <Card className="flex flex-col gap-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="font-mono text-xs text-ink-500 dark:text-paper-400">
                Edited duration: {formatTimecode(clipDuration(clip))}
              </div>
              <Button variant="secondary" onClick={downloadEdited} loading={downloading} disabled={!clip}>
                <Download className="h-4 w-4" aria-hidden /> Download WAV
              </Button>
            </div>
            <p className="font-mono text-[11px] text-ink-400 dark:text-paper-500">
              <Sparkles className="mr-1 inline h-3 w-3" aria-hidden />
              Director narrations live outside the generation library, so there is no “save to library” here — download the
              edited WAV when you are happy with it. MP3 export is available for library generations in the history editor.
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
