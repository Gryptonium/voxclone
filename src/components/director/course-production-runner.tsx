'use client';

import { useState, useEffect, useCallback } from 'react';
import type { ProductionQueue } from '@/lib/director/course-project';

interface Props {
  queue: ProductionQueue;
  courseId: string;
  onComplete?: () => void;
}

export function CourseProductionRunnerPanel({ queue: initialQueue, courseId, onComplete }: Props) {
  const [queue, setQueue] = useState(initialQueue);
  const [elapsed, setElapsed] = useState(0);
  const [showErrors, setShowErrors] = useState(false);

  // Poll queue state
  const pollQueue = useCallback(async () => {
    try {
      const res = await fetch(`/api/director/course/projects?id=${courseId}`);
      const data = await res.json();
      if (data.queue) {
        setQueue(data.queue);

        // If queue is done, notify
        if (data.queue.state === 'idle' || data.queue.state === 'cancelled') {
          onComplete?.();
        }
      }
    } catch (e) {
      console.error('Poll failed:', e);
    }
  }, [courseId, onComplete]);

  useEffect(() => {
    if (queue.state !== 'running') return;

    const interval = setInterval(() => {
      pollQueue();
    }, 3000); // Poll every 3 seconds

    return () => clearInterval(interval);
  }, [queue.state, pollQueue]);

  // Track elapsed time
  useEffect(() => {
    if (queue.state !== 'running' || !queue.startedAt) return;

    const startMs = new Date(queue.startedAt).getTime();
    const tick = () => setElapsed(Math.floor((Date.now() - startMs) / 1000));
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [queue.state, queue.startedAt]);

  const progress = queue.totalJobs > 0
    ? Math.round((queue.completedJobs / queue.totalJobs) * 100)
    : 0;

  const handlePause = async () => {
    try {
      await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause-production', courseId }),
      });
      pollQueue();
    } catch (e) {
      console.error('Pause failed:', e);
    }
  };

  const handleResume = async () => {
    try {
      await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resume-production', courseId }),
      });
      pollQueue();
    } catch (e) {
      console.error('Resume failed:', e);
    }
  };

  const handleCancel = async () => {
    if (!confirm('Cancel production? Completed work will be preserved.')) return;
    try {
      await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel-production', courseId }),
      });
      pollQueue();
    } catch (e) {
      console.error('Cancel failed:', e);
    }
  };

  const formatElapsed = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  };

  const formatEta = (seconds: number | undefined) => {
    if (!seconds) return '…';
    return formatElapsed(seconds);
  };

  // Count error jobs
  const failedJobs = queue.jobs.filter((j) => j.status === 'failed');
  const currentJob = queue.jobs.find((j) => j.id === queue.currentJobId);

  return (
    <div className="border border-ink-200 dark:border-paper-700 rounded-xl overflow-hidden bg-white dark:bg-ink-800">
      {/* Header */}
      <div className="bg-ink-50 dark:bg-paper-800 px-4 py-3 flex items-center justify-between">
        <div>
          <h4 className="font-medium text-ink-900 dark:text-paper-100">
            Course Production
          </h4>
          <span className="text-xs text-ink-500 dark:text-paper-400">
            {queue.completedJobs} of {queue.totalJobs} jobs
          </span>
        </div>
        <div className="flex gap-2">
          {queue.state === 'running' && (
            <>
              <button
                onClick={handlePause}
                className="px-3 py-1 text-xs bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 rounded-lg hover:bg-amber-200 dark:hover:bg-amber-900/50"
              >
                Pause
              </button>
              <button
                onClick={handleCancel}
                className="px-3 py-1 text-xs bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 rounded-lg hover:bg-red-200 dark:hover:bg-red-900/50"
              >
                Cancel
              </button>
            </>
          )}
          {(queue.state === 'paused' || queue.state === 'cancelled') && (
            <button
              onClick={handleResume}
              className="px-3 py-1 text-xs bg-signal-600 text-white rounded-lg hover:bg-signal-700"
            >
              Resume Production
            </button>
          )}
        </div>
      </div>

      {/* Progress */}
      <div className="px-4 py-3 space-y-3">
        {/* Progress bar */}
        <div>
          <div className="w-full h-3 bg-ink-100 dark:bg-paper-800 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                queue.state === 'running' ? 'bg-signal-500' : 'bg-ink-400 dark:bg-paper-500'
              }`}
              style={{ width: `${progress}%` }}
            />
          </div>
          <div className="flex justify-between text-xs text-ink-500 dark:text-paper-400 mt-1">
            <span>{progress}%</span>
            <span>Elapsed: {formatElapsed(elapsed)}</span>
          </div>
        </div>

        {/* ETA */}
        {queue.state === 'running' && (
          <div className="text-sm text-ink-600 dark:text-paper-300">
            Estimated remaining: ~{formatEta(queue.jobs.find((j) => j.status === 'pending') ? undefined : undefined)}
          </div>
        )}

        {/* Status text */}
        <div className="text-sm">
          {queue.state === 'running' && currentJob && (
            <span className="text-signal-600 dark:text-signal-400">
              Processing: {currentJob.type} — {currentJob.lectureId.slice(0, 12)}…
            </span>
          )}
          {queue.state === 'paused' && (
            <span className="text-amber-600 dark:text-amber-400">Production paused</span>
          )}
          {queue.state === 'cancelled' && (
            <span className="text-red-600 dark:text-red-400">Production cancelled</span>
          )}
          {queue.state === 'idle' && queue.completedAt && (
            <span className="text-green-600 dark:text-green-400">
              Production complete — {queue.completedJobs} jobs done
              {queue.failedJobs > 0 && `, ${queue.failedJobs} failed`}
            </span>
          )}
        </div>

        {/* Failed jobs */}
        {failedJobs.length > 0 && (
          <div>
            <button
              onClick={() => setShowErrors(!showErrors)}
              className="text-xs text-red-600 dark:text-red-400 hover:underline"
            >
              {failedJobs.length} failed {failedJobs.length === 1 ? 'job' : 'jobs'} — {showErrors ? 'hide' : 'show details'}
            </button>
            {showErrors && (
              <div className="mt-2 space-y-2">
                {failedJobs.map((job) => (
                  <div
                    key={job.id}
                    className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-lg p-3 text-xs"
                  >
                    <div className="font-medium text-red-800 dark:text-red-200">
                      {job.type} — Lecture {job.lectureId.slice(0, 12)}
                    </div>
                    <div className="text-red-600 dark:text-red-300 mt-1">
                      {job.error}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Job breakdown */}
        <div className="flex gap-4 text-xs text-ink-500 dark:text-paper-400">
          <span>Complete: {queue.completedJobs}</span>
          <span>Failed: {queue.failedJobs}</span>
          <span>Pending: {queue.jobs.filter((j) => j.status === 'pending').length}</span>
          <span>Running: {queue.jobs.filter((j) => j.status === 'running').length}</span>
        </div>
      </div>
    </div>
  );
}
