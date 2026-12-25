'use client';

import { useCallback, useEffect, useRef } from 'react';
import { formatTimecode, type AudioClip } from '@/lib/audio-editing';

export interface EditorView {
  start: number;
  end: number;
}

export interface FadeDraft {
  kind: 'in' | 'out';
  /** Boundary of the fade region in seconds (inside the selection). */
  position: number;
}

/**
 * Loudness color ramp — steel → phosphor green → signal amber → rec red.
 * Quiet peaks stay cool; hot peaks glow warm, like a studio VU meter.
 */
const LOUDNESS_STOPS: ReadonlyArray<readonly [number, readonly [number, number, number]]> = [
  [0, [110, 120, 135]], // steel slate
  [0.3, [80, 176, 129]], // meter-500
  [0.62, [221, 154, 43]], // signal-500
  [0.88, [238, 95, 84]], // rec-400
  [1, [244, 141, 131]], // rec-300
];

const LOUDNESS_LUT: ReadonlyArray<readonly [number, number, number]> = (() => {
  const N = 64;
  const lut: Array<[number, number, number]> = [];
  for (let i = 0; i < N; i++) {
    const amp = i / (N - 1);
    let lo = LOUDNESS_STOPS[0]!;
    let hi = LOUDNESS_STOPS[LOUDNESS_STOPS.length - 1]!;
    for (let s = 0; s < LOUDNESS_STOPS.length - 1; s++) {
      const a = LOUDNESS_STOPS[s]!;
      const b = LOUDNESS_STOPS[s + 1]!;
      if (amp >= a[0] && amp <= b[0]) {
        lo = a;
        hi = b;
        break;
      }
    }
    const span = Math.max(1e-6, hi[0] - lo[0]);
    const t = (amp - lo[0]) / span;
    lut.push([
      Math.round(lo[1][0] + (hi[1][0] - lo[1][0]) * t),
      Math.round(lo[1][1] + (hi[1][1] - lo[1][1]) * t),
      Math.round(lo[1][2] + (hi[1][2] - lo[1][2]) * t),
    ]);
  }
  return lut;
})();

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Interactive canvas waveform for the audio editor.
 *
 * Renders min/max peaks for the visible window (recomputed per draw so zoom
 * stays sample-accurate) as loudness-colored gradient columns, plus a time
 * ruler, a soft glowing playhead, and a selection overlay. Hovering shows a
 * dashed scrub preview with a timecode readout.
 * Interactions: click seeks, drag selects a region, double-click selects all.
 *
 * Fade handles: when a selection exists, small triangular handles appear at
 * the selection edges. Drag a handle inward to preview a fade (drawn as a
 * shaded triangle on the canvas) and release to commit it. The handles are
 * real focusable buttons: Tab to one, then use ←/→ (PageUp/PageDown for
 * bigger steps, Home/End for the edges) to position it and Enter/Space to
 * commit, Escape to cancel.
 */
export function WaveformEditor({
  clip,
  playhead,
  selection,
  view,
  fadeDraft,
  onFadeDraftChange,
  onFadeDraftCommit,
  onFadeDraftCancel,
  onSeek,
  onSelect,
  onSelectAll,
  height = 160,
}: {
  clip: AudioClip | null;
  playhead: number;
  selection: { start: number; end: number } | null;
  view: EditorView;
  fadeDraft?: FadeDraft | null;
  onFadeDraftChange?(kind: 'in' | 'out', position: number): void;
  onFadeDraftCommit?(kind: 'in' | 'out', position: number): void;
  onFadeDraftCancel?(): void;
  onSeek(seconds: number): void;
  onSelect(start: number, end: number): void;
  onSelectAll(): void;
  height?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ downX: number; downTime: number; moved: boolean } | null>(null);
  const handleDragRef = useRef<FadeDraft['kind'] | null>(null);
  // Hover-to-scrub preview state (kept in refs so draws stay cheap and stable).
  const hoverRef = useRef<number | null>(null);
  const hoverFrameRef = useRef<number | null>(null);
  // Offscreen cache of the peak pass — redrawn only when clip/view/size change.
  const waveCacheRef = useRef<{ clip: AudioClip | null; start: number; end: number; devW: number; devH: number; canvas: HTMLCanvasElement } | null>(null);
  const propsRef = useRef({ clip, playhead, selection, view, fadeDraft, onFadeDraftChange, onFadeDraftCommit, onFadeDraftCancel, onSeek, onSelect, onSelectAll });
  propsRef.current = { clip, playhead, selection, view, fadeDraft, onFadeDraftChange, onFadeDraftCommit, onFadeDraftCancel, onSeek, onSelect, onSelectAll };

  const timeAt = useCallback((clientX: number, rect: DOMRect): number => {
    const v = propsRef.current.view;
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return v.start + pct * (v.end - v.start);
  }, []);

  const clampToSelection = useCallback((t: number): number => {
    const sel = propsRef.current.selection;
    if (!sel || sel.end - sel.start <= 0.001) return t;
    return Math.max(sel.start, Math.min(sel.end, t));
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { clip, playhead, selection, view, fadeDraft } = propsRef.current;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const rulerH = 20;
    const waveTop = 4;
    const waveBottom = h - rulerH - 4;
    const centerY = (waveTop + waveBottom) / 2;
    const halfH = (waveBottom - waveTop) / 2;

    // Theme is applied as a `dark` class on <html> (next-themes, attribute="class").
    const dark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
    const faintColor = dark ? 'rgba(148,163,184,0.18)' : 'rgba(51,65,85,0.14)';

    // ---- waveform pass -------------------------------------------------------
    // Gradient peaks colored by loudness: each column fades from a dim base up to
    // a VU-meter color (steel → green → amber → red) at its tip. Rendered once to
    // an offscreen canvas per (clip, view, size) so hover/playback redraws only
    // paint the cheap overlays on top.
    const devW = Math.round(w * dpr);
    const devH = Math.round(h * dpr);
    const cache = waveCacheRef.current;
    if (
      !cache ||
      cache.clip !== clip ||
      cache.start !== view.start ||
      cache.end !== view.end ||
      cache.devW !== devW ||
      cache.devH !== devH
    ) {
      const off = document.createElement('canvas');
      off.width = devW;
      off.height = devH;
      const octx = off.getContext('2d');
      if (octx) {
        octx.setTransform(dpr, 0, 0, dpr, 0, 0);
        octx.clearRect(0, 0, w, h);
        octx.fillStyle = faintColor;
        octx.fillRect(0, centerY - 0.5, w, 1);
        if (clip && clip.length > 0) {
          const sr = clip.sampleRate;
          const frameStart = Math.max(0, Math.round(view.start * sr));
          const frameEnd = Math.min(clip.length, Math.round(view.end * sr));
          for (let x = 0; x < w; x++) {
            const t0 = view.start + (x / w) * (view.end - view.start);
            const t1 = view.start + ((x + 1) / w) * (view.end - view.start);
            const f0 = Math.max(frameStart, Math.round(t0 * sr));
            const f1 = Math.min(frameEnd, Math.max(f0 + 1, Math.round(t1 * sr)));
            let min = 0;
            let max = 0;
            const numCh = clip.channels.length;
            for (let i = f0; i < f1; i++) {
              let v = 0;
              for (let c = 0; c < numCh; c++) v += clip.channels[c]![i]! / numCh;
              if (v < min) min = v;
              if (v > max) max = v;
            }
            const amp = Math.max(Math.abs(min), Math.abs(max));
            const yTop = centerY - amp * halfH;
            const yBot = centerY + amp * halfH;
            const li = Math.min(LOUDNESS_LUT.length - 1, Math.max(0, Math.round(amp * (LOUDNESS_LUT.length - 1))));
            const [r, g, b] = LOUDNESS_LUT[li]!;
            const grad = octx.createLinearGradient(0, yBot, 0, yTop);
            grad.addColorStop(0, `rgba(${r},${g},${b},0.18)`);
            grad.addColorStop(0.55, `rgba(${r},${g},${b},0.5)`);
            grad.addColorStop(1, `rgba(${r},${g},${b},0.95)`);
            octx.fillStyle = grad;
            octx.fillRect(x, yTop, 1, Math.max(1, yBot - yTop));
          }
        }
      }
      waveCacheRef.current = { clip, start: view.start, end: view.end, devW, devH, canvas: off };
    }
    const wave = waveCacheRef.current;
    if (wave) ctx.drawImage(wave.canvas, 0, 0, w, h);

    // Selection overlay.
    if (selection && selection.end > selection.start) {
      const v = view;
      const x0 = ((selection.start - v.start) / (v.end - v.start)) * w;
      const x1 = ((selection.end - v.start) / (v.end - v.start)) * w;
      const selColor = dark ? 'rgba(251,191,36,0.28)' : 'rgba(217,119,6,0.25)';
      const selBorder = dark ? 'rgba(251,191,36,0.9)' : 'rgba(180,83,9,0.9)';
      ctx.fillStyle = selColor;
      ctx.fillRect(x0, waveTop, Math.max(1, x1 - x0), waveBottom - waveTop);
      ctx.fillStyle = selBorder;
      ctx.fillRect(x0, waveTop, 1, waveBottom - waveTop);
      ctx.fillRect(x1, waveTop, 1, waveBottom - waveTop);
    }

    // Fade preview: a shaded triangle over the fade region while a handle is
    // being dragged (or positioned with the keyboard).
    if (fadeDraft && selection && selection.end > selection.start) {
      const v = view;
      const range = Math.max(1e-3, v.end - v.start);
      const x0 = ((selection.start - v.start) / range) * w;
      const x1 = ((selection.end - v.start) / range) * w;
      const xp = ((fadeDraft.position - v.start) / range) * w;
      const fadeColor = dark ? 'rgba(167,139,250,0.4)' : 'rgba(109,40,217,0.3)';
      ctx.fillStyle = fadeColor;
      ctx.beginPath();
      if (fadeDraft.kind === 'in') {
        // Energy ramps up from the selection start to the handle boundary.
        ctx.moveTo(x0, waveBottom);
        ctx.lineTo(xp, waveTop);
        ctx.lineTo(xp, waveBottom);
      } else {
        // Energy ramps down from the handle boundary to the selection end.
        ctx.moveTo(xp, waveTop);
        ctx.lineTo(x1, waveBottom);
        ctx.lineTo(xp, waveBottom);
      }
      ctx.closePath();
      ctx.fill();
      // Boundary line.
      ctx.fillStyle = dark ? 'rgba(196,181,253,0.9)' : 'rgba(109,40,217,0.7)';
      ctx.fillRect(xp, waveTop, 1.5, waveBottom - waveTop);
    }

    // Time ruler.
    const range = Math.max(1e-3, view.end - view.start);
    const steps = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    const step = steps.find((s) => range / s <= w / 90) ?? steps[steps.length - 1]!;
    ctx.fillStyle = dark ? 'rgba(203,213,225,0.75)' : 'rgba(71,85,105,0.75)';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    const firstTick = Math.ceil(view.start / step) * step;
    for (let t = firstTick; t <= view.end + 1e-6; t += step) {
      const x = ((t - view.start) / range) * w;
      ctx.fillRect(x, h - rulerH, 1, 4);
      ctx.fillText(formatTick(t), x + 3, h - rulerH + 11);
    }
    ctx.fillStyle = faintColor;
    ctx.fillRect(0, h - rulerH - 4, w, 1);

    // Hover-to-scrub preview: a dashed ghost playhead with a timecode readout.
    const hover = hoverRef.current;
    if (hover !== null && !dragRef.current && hover >= view.start && hover <= view.end) {
      const hx = ((hover - view.start) / range) * w;
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = dark ? 'rgba(229,176,74,0.85)' : 'rgba(221,154,43,0.8)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx + 0.5, waveTop);
      ctx.lineTo(hx + 0.5, waveBottom);
      ctx.stroke();
      ctx.restore();
      const label = formatTimecode(hover);
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(label).width;
      const bw = tw + 12;
      const bh = 16;
      const bx = Math.max(0, Math.min(w - bw, hx - bw / 2));
      roundRectPath(ctx, bx, 2, bw, bh, 4);
      ctx.fillStyle = dark ? 'rgba(22,25,32,0.92)' : 'rgba(255,255,255,0.94)';
      ctx.fill();
      ctx.fillStyle = dark ? '#e5b04a' : '#c5811e';
      ctx.fillText(label, bx + 6, bh - 4);
    }

    // Soft playhead: a glowing accent line that fades toward the baseline, with
    // a rounded cap — gentler than the old hard red bar + triangle.
    if (playhead >= view.start && playhead <= view.end) {
      const x = ((playhead - view.start) / range) * w;
      const accent = dark ? '229,176,74' : '221,154,43'; // signal-400 / signal-500
      ctx.fillStyle = `rgba(${accent},0.12)`;
      ctx.fillRect(x - 4.5, waveTop, 10, waveBottom - waveTop);
      const pg = ctx.createLinearGradient(0, waveTop, 0, waveBottom);
      pg.addColorStop(0, `rgba(${accent},0.95)`);
      pg.addColorStop(0.55, `rgba(${accent},0.4)`);
      pg.addColorStop(1, `rgba(${accent},0.12)`);
      ctx.fillStyle = pg;
      ctx.fillRect(x - 0.75, waveTop, 1.5, waveBottom - waveTop);
      ctx.beginPath();
      ctx.arc(x, waveTop + 3, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = dark ? '#eac571' : '#dd9a2b';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, waveTop + 2.4, 1.3, 0, Math.PI * 2);
      ctx.fillStyle = dark ? 'rgba(253,248,238,0.85)' : 'rgba(255,255,255,0.85)';
      ctx.fill();
    }
  }, []);

  useEffect(() => {
    draw();
  }, [draw, clip, playhead, selection, view, fadeDraft]);

  useEffect(() => {
    const onResize = () => draw();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [draw]);

  // Cancel any pending hover redraw on unmount.
  useEffect(() => {
    return () => {
      if (hoverFrameRef.current !== null) cancelAnimationFrame(hoverFrameRef.current);
    };
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    dragRef.current = { downX: e.clientX, downTime: timeAt(e.clientX, rect), moved: false };
    // Hide the hover preview once a drag starts.
    hoverRef.current = null;
    draw();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const t = timeAt(e.clientX, rect);
    if (drag) {
      if (Math.abs(e.clientX - drag.downX) > 3) {
        drag.moved = true;
        const { onSelect } = propsRef.current;
        const start = Math.min(drag.downTime, t);
        const end = Math.max(drag.downTime, t);
        onSelect(start, end);
      }
      return;
    }
    // Hover-to-scrub preview — coalesce moves into one redraw per animation frame.
    hoverRef.current = t;
    if (hoverFrameRef.current === null) {
      hoverFrameRef.current = requestAnimationFrame(() => {
        hoverFrameRef.current = null;
        draw();
      });
    }
  };

  const onPointerLeave = () => {
    if (dragRef.current) return;
    if (hoverFrameRef.current !== null) {
      cancelAnimationFrame(hoverFrameRef.current);
      hoverFrameRef.current = null;
    }
    hoverRef.current = null;
    draw();
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    const canvas = canvasRef.current;
    if (!drag || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const t = timeAt(e.clientX, rect);
    const { onSeek, onSelect } = propsRef.current;
    if (!drag.moved) {
      // Plain click: seek (and clear any stale selection).
      onSeek(t);
      onSelect(0, 0);
    }
  };

  const onDoubleClick = () => {
    propsRef.current.onSelectAll();
  };

  // ---- fade handles --------------------------------------------------------
  const handlePointerDown = (kind: 'in' | 'out') => (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    handleDragRef.current = kind;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const t = clampToSelection(timeAt(e.clientX, canvas.getBoundingClientRect()));
    propsRef.current.onFadeDraftChange?.(kind, t);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const kind = handleDragRef.current;
    const canvas = canvasRef.current;
    if (!kind || !canvas) return;
    const t = clampToSelection(timeAt(e.clientX, canvas.getBoundingClientRect()));
    propsRef.current.onFadeDraftChange?.(kind, t);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const kind = handleDragRef.current;
    handleDragRef.current = null;
    if (!kind) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const t = clampToSelection(timeAt(e.clientX, canvas.getBoundingClientRect()));
    propsRef.current.onFadeDraftCommit?.(kind, t);
  };

  const handleKeyDown = (kind: 'in' | 'out') => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const sel = propsRef.current.selection;
    if (!sel || sel.end - sel.start <= 0.001) return;
    const span = sel.end - sel.start;
    const step = Math.max(0.01, span / 200);
    const current = propsRef.current.fadeDraft?.kind === kind ? propsRef.current.fadeDraft.position : kind === 'in' ? sel.start : sel.end;
    let next: number | null = null;
    switch (e.key) {
      case 'ArrowLeft':
        next = current - step;
        break;
      case 'ArrowRight':
        next = current + step;
        break;
      case 'PageDown':
        next = current - step * 10;
        break;
      case 'PageUp':
        next = current + step * 10;
        break;
      case 'Home':
        next = sel.start;
        break;
      case 'End':
        next = sel.end;
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        propsRef.current.onFadeDraftCommit?.(kind, current);
        return;
      case 'Escape':
        e.preventDefault();
        propsRef.current.onFadeDraftCancel?.();
        return;
      default:
        return;
    }
    e.preventDefault();
    propsRef.current.onFadeDraftChange?.(kind, clampToSelection(next));
  };

  const pct = (seconds: number) => `${((seconds - view.start) / Math.max(1e-3, view.end - view.start)) * 100}%`;

  const leftPos = fadeDraft?.kind === 'in' ? fadeDraft.position : selection?.start ?? 0;
  const rightPos = fadeDraft?.kind === 'out' ? fadeDraft.position : selection?.end ?? 0;

  return (
    <div className="relative" style={{ height }}>
      <canvas
        ref={canvasRef}
        role="application"
        aria-label="Waveform editor: click to seek, drag to select a region, double-click to select all"
        className="block h-full w-full cursor-crosshair touch-none select-none rounded-lg bg-ink-950/60 dark:bg-ink-900/70"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerLeave}
        onDoubleClick={onDoubleClick}
      />
      {selection && selection.end > selection.start && (
        <>
          <button
            type="button"
            className="group absolute top-0 z-10 flex h-full w-5 -translate-x-1/2 cursor-ew-resize touch-none items-start justify-center outline-none select-none"
            style={{ left: pct(leftPos) }}
            aria-label={`Fade in handle${fadeDraft?.kind === 'in' ? ` at ${formatTimecode(fadeDraft.position)}` : ' — drag inward to fade in from the selection start'}`}
            onPointerDown={handlePointerDown('in')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => {
              handleDragRef.current = null;
            }}
            onKeyDown={handleKeyDown('in')}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <span
              aria-hidden
              className="mt-0.5 h-0 w-0 border-x-[5px] border-t-[8px] border-x-transparent border-t-violet-500 drop-shadow transition-transform group-focus-visible:scale-125 dark:border-t-violet-400"
            />
            <span
              aria-hidden
              className="absolute top-2 bottom-6 w-[2px] rounded bg-violet-500/80 group-focus-visible:bg-violet-600 dark:bg-violet-400/80"
            />
          </button>
          <button
            type="button"
            className="group absolute top-0 z-10 flex h-full w-5 -translate-x-1/2 cursor-ew-resize touch-none items-start justify-center outline-none select-none"
            style={{ left: pct(rightPos) }}
            aria-label={`Fade out handle${fadeDraft?.kind === 'out' ? ` at ${formatTimecode(fadeDraft.position)}` : ' — drag inward to fade out to the selection end'}`}
            onPointerDown={handlePointerDown('out')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => {
              handleDragRef.current = null;
            }}
            onKeyDown={handleKeyDown('out')}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <span
              aria-hidden
              className="mt-0.5 h-0 w-0 border-x-[5px] border-t-[8px] border-x-transparent border-t-violet-500 drop-shadow transition-transform group-focus-visible:scale-125 dark:border-t-violet-400"
            />
            <span
              aria-hidden
              className="absolute top-2 bottom-6 w-[2px] rounded bg-violet-500/80 group-focus-visible:bg-violet-600 dark:bg-violet-400/80"
            />
          </button>
        </>
      )}
    </div>
  );
}

function formatTick(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const t = Math.round((seconds % 1) * 10);
  return `${m}:${s.toString().padStart(2, '0')}.${t}`;
}
