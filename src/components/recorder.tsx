'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, RotateCcw, Square } from 'lucide-react';
import { Button } from '@/components/ui';
import { Waveform } from '@/components/waveform';
import { formatDuration } from '@/lib/client';

const LEVEL_BARS = 48;

export function Recorder({
  onRecorded,
  disabled,
  maxSeconds = 600,
}: {
  onRecorded: (file: File, durationSeconds: number) => void;
  disabled?: boolean;
  maxSeconds?: number;
}) {
  const [status, setStatus] = useState<'idle' | 'recording' | 'stopping'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [levels, setLevels] = useState<number[] | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const startTimeRef = useRef(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);

  /**
   * Connect the mic stream to an AnalyserNode and pump frequency data into the
   * waveform bars. Falls back silently (static seeded waveform) when the Web
   * Audio API is unavailable or fails to initialize.
   */
  const startAnalyser = useCallback((stream: MediaStream) => {
    try {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor || !('AnalyserNode' in window)) return;
      const ctx = new Ctor();
      // Safari may start the context suspended even inside a gesture flow;
      // resume so the meter doesn't silently read silence.
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.6;
      ctx.createMediaStreamSource(stream).connect(analyser);
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      setLevels(new Array(LEVEL_BARS).fill(0));

      const freq = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(freq);
        const next: number[] = [];
        const step = freq.length / LEVEL_BARS;
        for (let i = 0; i < LEVEL_BARS; i++) {
          const start = Math.floor(i * step);
          const end = Math.floor((i + 1) * step);
          let sum = 0;
          let count = 0;
          for (let j = start; j < end; j++) {
            sum += freq[j] ?? 0;
            count++;
          }
          next.push(count > 0 ? sum / count / 255 : 0);
        }
        setLevels(next);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // Graceful fallback: keep the static seeded waveform.
    }
  }, []);

  const stopAnalyser = useCallback(() => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    analyserRef.current?.disconnect();
    analyserRef.current = null;
    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => {});
    setLevels(null);
  }, []);

  const stopTracks = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  const stopRecording = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      setStatus('stopping');
      recorderRef.current.stop();
    } else {
      stopAnalyser();
      stopTracks();
    }
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  }, [stopAnalyser]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      stopAnalyser();
      stopTracks();
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
    };
  }, [stopAnalyser]);

  const startRecording = useCallback(async () => {
    setError(null);
    setElapsed(0);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
      const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = recorder;
      chunksRef.current = [];
      startTimeRef.current = Date.now();

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        const seconds = Math.max(0, (Date.now() - startTimeRef.current) / 1000);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        const ext = recorder.mimeType.includes('mp4') ? '.m4a' : '.webm';
        const file = new File([blob], `recording-${Date.now()}${ext}`, { type: blob.type });
        setStatus('idle');
        setElapsed(0);
        if (blob.size > 0) onRecorded(file, seconds);
        stopAnalyser();
        stopTracks();
      };

      startAnalyser(stream);
      recorder.start();
      setStatus('recording');
      timerRef.current = setInterval(() => {
        const el = (Date.now() - startTimeRef.current) / 1000;
        setElapsed(el);
        if (el >= maxSeconds) stopRecording();
      }, 250);
    } catch {
      setError('Microphone access was denied or is unavailable. Check browser permissions, then try again.');
      setStatus('idle');
    }
  }, [maxSeconds, onRecorded, startAnalyser, stopRecording]);

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-dashed p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {status === 'recording' || status === 'stopping' ? (
            <span className="relative flex h-10 w-10 items-center justify-center">
              <span className="rec-dot absolute inline-flex h-full w-full rounded-full bg-rec-500/30" aria-hidden />
              <span className="relative flex h-9 w-9 items-center justify-center rounded-full bg-rec-600 text-white">
                <Square className="h-4 w-4" fill="currentColor" aria-hidden />
              </span>
            </span>
          ) : (
            <span className="flex h-10 w-10 items-center justify-center rounded-full border border-ink-200 bg-ink-950 text-signal-400 dark:border-ink-700">
              <Mic className="h-5 w-5" aria-hidden />
            </span>
          )}
          <div>
            <p className="text-sm font-medium">
              {status === 'recording' ? 'Recording… speak clearly in a quiet room' : status === 'stopping' ? 'Finalizing…' : 'Record a voice sample'}
            </p>
            <p className="font-mono text-sm text-ink-500 dark:text-paper-400" aria-live="polite">
              {status === 'recording' || status === 'stopping' ? formatDuration(elapsed) : 'Not recording'}
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          {status === 'recording' || status === 'stopping' ? (
            <Button variant="danger" size="sm" onClick={stopRecording} disabled={status === 'stopping'}>
              <Square className="h-4 w-4" fill="currentColor" aria-hidden />
              Stop
            </Button>
          ) : (
            <Button size="sm" onClick={startRecording} disabled={disabled}>
              <Mic className="h-4 w-4" aria-hidden />
              Start recording
            </Button>
          )}
        </div>
      </div>

      {/* Live input meter */}
      {status === 'recording' && (
        <div className="rounded-lg border border-ink-200 bg-ink-950/40 p-3 dark:border-ink-700">
          <div className="mb-1.5 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.18em] text-ink-400 dark:text-paper-500">
            <span className="inline-flex items-center gap-1.5 text-signal-600 dark:text-signal-400">
              <span className="rec-dot inline-block h-1.5 w-1.5 rounded-full bg-rec-500" aria-hidden />
              Live input
            </span>
            <span>{levels ? 'Level meter' : 'Monitor'}</span>
          </div>
          <Waveform
            seed="recorder-live"
            bars={LEVEL_BARS}
            heights={levels ?? undefined}
            className="h-12"
            barClassName="bg-signal-500/80 dark:bg-signal-400/70"
          />
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs font-medium text-rec-600 dark:text-rec-400">
          {error}
        </p>
      )}
      <p className="font-mono text-[11px] text-ink-500 dark:text-paper-400">
        <RotateCcw className="mr-1 inline h-3 w-3" aria-hidden />
        Aim for several minutes of clean, continuous speech. You can record again to replace the sample.
      </p>
    </div>
  );
}
