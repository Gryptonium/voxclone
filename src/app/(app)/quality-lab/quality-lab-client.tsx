'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  Play,
  RefreshCw,
  Search,
  Settings,
  Shield,
  SkipForward,
  Volume2,
  X,
} from 'lucide-react';
import { api, ApiClientError } from '@/lib/client';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  FullPageLoader,
  Input,
  Progress,
  Select,
  Spinner,
} from '@/components/ui';
import { useToast } from '@/components/toast';
import type { QASeverity, QAStatus, QASettings } from '@/lib/qa/types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface QAIssue {
  type: string;
  severity: QASeverity;
  message: string;
  startTime?: number;
  endTime?: number;
  confidence?: number;
  details?: Record<string, unknown>;
}

interface AudioQAResult {
  id: string;
  assetId: string;
  assetType: string;
  analyzedAt: string;
  status: QAStatus;
  score?: number;
  issues: QAIssue[];
  metrics: {
    durationSeconds: number;
    peakAmplitude: number;
    loudnessDb: number | null;
    silenceRatio: number;
    leadingSilenceSeconds: number;
    trailingSilenceSeconds: number;
    clipping: boolean;
    clippedSampleCount: number;
  };
  mode: 'fast' | 'deep';
  expectedScript?: string;
  transcription?: string;
  userDecision?: 'accepted' | 'regenerated' | 'false-positive';
  decidedAt?: string;
}

interface QASummary {
  totalAssets: number;
  passed: number;
  review: number;
  critical: number;
  failed: number;
  accepted: number;
  pending: number;
  results: AudioQAResult[];
}

interface CourseProject {
  id: string;
  name: string;
  sections: Array<{
    id: string;
    title: string;
    lectures: Array<{
      id: string;
      title: string;
      sectionId: string;
      lecture: {
        blocks: Array<{
          id: number;
          title: string;
          spokenText: string;
          audioStatus: string;
          audioKey?: string;
          durationSeconds?: number;
        }>;
      };
    }>;
  }>;
}

interface CourseSummary {
  id: string;
  name: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function severityIcon(severity: QASeverity) {
  switch (severity) {
    case 'critical': return <AlertTriangle className="h-4 w-4 text-rec-500" />;
    case 'warning': return <AlertTriangle className="h-4 w-4 text-signal-500" />;
    case 'info': return <Info className="h-4 w-4 text-sky-500" />;
  }
}

function severityBadge(severity: QASeverity) {
  switch (severity) {
    case 'critical': return <Badge tone="red">CRITICAL</Badge>;
    case 'warning': return <Badge tone="amber">WARNING</Badge>;
    case 'info': return <Badge tone="blue">INFO</Badge>;
  }
}

function statusBadge(status: QAStatus, decision?: string) {
  if (decision === 'accepted' || decision === 'false-positive') {
    return <Badge tone="green">Accepted</Badge>;
  }
  switch (status) {
    case 'pass': return <Badge tone="green">Pass</Badge>;
    case 'review': return <Badge tone="amber">Review</Badge>;
    case 'failed': return <Badge tone="red">Failed</Badge>;
    case 'pending': return <Badge tone="gray">Pending</Badge>;
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function QualityLabClient() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [course, setCourse] = useState<CourseProject | null>(null);
  const [summary, setSummary] = useState<QASummary | null>(null);
  const [selectedResult, setSelectedResult] = useState<AudioQAResult | null>(null);
  const [runningQA, setRunningQA] = useState(false);
  const [qaMode, setQaMode] = useState<'fast' | 'deep'>('fast');
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<QASettings>({
    autoFastQA: true,
    deepQABeforeExport: true,
    checkPronunciation: true,
    checkClipping: true,
    checkSilence: true,
    strictness: 'normal',
  });

  // Fetch courses
  const fetchCourses = useCallback(async () => {
    try {
      const res = await api<{ projects: CourseSummary[] }>('/api/director/course/projects');
      setCourses(res.projects);
    } catch (err) {
      toast('error', 'Failed to load courses.');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { fetchCourses(); }, [fetchCourses]);

  // Fetch QA results when course selected
  const fetchQAResults = useCallback(async (courseId: string) => {
    try {
      const [qaRes, courseRes] = await Promise.all([
        api<{ summary: QASummary; results: AudioQAResult[] }>(`/api/qa?courseId=${courseId}`),
        api<{ project: CourseProject }>(`/api/director/course/projects?id=${courseId}`),
      ]);
      setSummary(qaRes.summary);
      setCourse(courseRes.project);
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Failed to load QA results.');
    }
  }, [toast]);

  useEffect(() => {
    if (selectedCourseId) {
      fetchQAResults(selectedCourseId);
    } else {
      setSummary(null);
      setCourse(null);
    }
  }, [selectedCourseId, fetchQAResults]);

  // Load settings
  useEffect(() => {
    if (!selectedCourseId) return;
    api<{ settings: QASettings }>(`/api/qa?courseId=${selectedCourseId}&action=settings`)
      .then((res) => setSettings(res.settings))
      .catch(() => {});
  }, [selectedCourseId]);

  // Run QA
  const runQA = async (mode: 'fast' | 'deep') => {
    if (!selectedCourseId) return;
    setRunningQA(true);
    try {
      await api('/api/qa', {
        method: 'POST',
        body: { action: 'run-course-qa', courseId: selectedCourseId, mode },
      });
      toast('success', `${mode === 'fast' ? 'Fast' : 'Deep'} QA complete.`);
      await fetchQAResults(selectedCourseId);
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'QA failed.');
    } finally {
      setRunningQA(false);
    }
  };

  // Accept a result
  const acceptResult = async (assetId: string, decision: 'accepted' | 'false-positive') => {
    if (!selectedCourseId) return;
    try {
      await api('/api/qa', {
        method: 'POST',
        body: { action: 'accept', courseId: selectedCourseId, assetId, decision },
      });
      toast('success', decision === 'false-positive' ? 'Marked as false positive.' : 'Accepted.');
      await fetchQAResults(selectedCourseId);
      if (selectedResult?.assetId === assetId) {
        setSelectedResult(null);
      }
    } catch (err) {
      toast('error', 'Failed to update decision.');
    }
  };

  // Save settings
  const saveSettings = async () => {
    if (!selectedCourseId) return;
    try {
      await api('/api/qa', {
        method: 'POST',
        body: { action: 'update-settings', courseId: selectedCourseId, settings },
      });
      toast('success', 'Settings saved.');
      setShowSettings(false);
    } catch (err) {
      toast('error', 'Failed to save settings.');
    }
  };

  if (loading) return <FullPageLoader label="Loading Quality Lab…" />;

  // Build asset location map from course
  const assetLocation = new Map<string, { section: string; lecture: string; slideNum: number; spokenText: string }>();
  if (course) {
    for (const section of course.sections) {
      for (const entry of section.lectures) {
        for (const block of entry.lecture.blocks ?? []) {
          assetLocation.set(block.id.toString(), {
            section: section.title,
            lecture: entry.title,
            slideNum: block.id,
            spokenText: block.spokenText,
          });
        }
      }
    }
  }

  // Prioritize review queue: critical first, then warning, then info
  const reviewQueue = summary?.results
    .filter((r) => r.status !== 'pass' && !r.userDecision)
    .sort((a, b) => {
      const hasCriticalA = a.issues.some((i) => i.severity === 'critical');
      const hasCriticalB = b.issues.some((i) => i.severity === 'critical');
      if (hasCriticalA && !hasCriticalB) return -1;
      if (!hasCriticalA && hasCriticalB) return 1;
      return 0;
    }) ?? [];

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">
            Quality Lab
          </h1>
          <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
            Technical QA for generated audio. Detect issues before publishing.
          </p>
        </div>
        <div className="flex gap-2">
          {selectedCourseId && (
            <>
              <Button variant="secondary" size="sm" onClick={() => runQA('fast')} loading={runningQA}>
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> Run Fast QA
              </Button>
              <Button variant="secondary" size="sm" onClick={() => runQA('deep')} loading={runningQA}>
                <Search className="h-3.5 w-3.5" aria-hidden /> Run Deep QA
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setShowSettings(true)}>
                <Settings className="h-3.5 w-3.5" aria-hidden /> Settings
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Course selector */}
      <Field label="Select Course" className="max-w-md">
        <Select value={selectedCourseId} onChange={(e) => { setSelectedCourseId(e.target.value); setSelectedResult(null); }}>
          <option value="">Choose a course…</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </Select>
      </Field>

      {!selectedCourseId && (
        <EmptyState
          icon={<CheckCircle2 className="h-10 w-10" aria-hidden />}
          title="Select a course to run QA"
          description="Choose a course above to analyze its generated audio assets for technical issues."
        />
      )}

      {/* QA Summary */}
      {selectedCourseId && summary && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Card className="p-4 text-center">
              <p className="font-display text-2xl font-bold">{summary.totalAssets}</p>
              <p className="font-mono text-[10px] uppercase tracking-wider text-ink-500 dark:text-paper-400">Total Assets</p>
            </Card>
            <Card className="p-4 text-center">
              <p className="font-display text-2xl font-bold text-meter-600">{summary.passed}</p>
              <p className="font-mono text-[10px] uppercase tracking-wider text-ink-500 dark:text-paper-400">Pass</p>
            </Card>
            <Card className="p-4 text-center">
              <p className="font-display text-2xl font-bold text-signal-600">{summary.review}</p>
              <p className="font-mono text-[10px] uppercase tracking-wider text-ink-500 dark:text-paper-400">Review</p>
            </Card>
            <Card className="p-4 text-center">
              <p className="font-display text-2xl font-bold text-rec-600">{summary.critical}</p>
              <p className="font-mono text-[10px] uppercase tracking-wider text-ink-500 dark:text-paper-400">Critical</p>
            </Card>
            <Card className="p-4 text-center">
              <p className="font-display text-2xl font-bold text-violet-600">{summary.accepted}</p>
              <p className="font-mono text-[10px] uppercase tracking-wider text-ink-500 dark:text-paper-400">Accepted</p>
            </Card>
          </div>

          {/* Progress bar */}
          {summary.totalAssets > 0 && (
            <div className="flex items-center gap-3">
              <Progress
                value={summary.passed + summary.accepted}
                max={summary.totalAssets}
                label="QA progress"
                className="flex-1"
              />
              <span className="text-xs text-ink-500 dark:text-paper-400">
                {Math.round(((summary.passed + summary.accepted) / summary.totalAssets) * 100)}% clear
              </span>
            </div>
          )}

          {/* Review Queue */}
          {reviewQueue.length > 0 && (
            <div className="flex flex-col gap-3">
              <h2 className="font-display text-lg font-semibold">
                Review Queue ({reviewQueue.length})
              </h2>
              {reviewQueue.map((result) => {
                const loc = assetLocation.get(result.assetId);
                const topIssue = result.issues.sort((a, b) => {
                  const order = { critical: 0, warning: 1, info: 2 };
                  return (order[a.severity] ?? 3) - (order[b.severity] ?? 3);
                })[0];

                return (
                  <div
                    key={result.id}
                    className={`card p-4 cursor-pointer transition hover:shadow-md ${
                      selectedResult?.id === result.id ? 'ring-2 ring-signal-500' : ''
                    }`}
                    onClick={() => setSelectedResult(selectedResult?.id === result.id ? null : result)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setSelectedResult(selectedResult?.id === result.id ? null : result); }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                        {topIssue && severityIcon(topIssue.severity)}
                        <div>
                          <div className="flex items-center gap-2">
                            {topIssue && severityBadge(topIssue.severity)}
                            {loc && (
                              <span className="text-xs text-ink-500 dark:text-paper-400">
                                {loc.section} / {loc.lecture} / Slide {loc.slideNum}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-sm text-ink-700 dark:text-paper-200">
                            {topIssue?.message ?? 'No issues'}
                          </p>
                          {result.issues.length > 1 && (
                            <p className="mt-0.5 text-xs text-ink-400">
                              +{result.issues.length - 1} more issue{result.issues.length > 2 ? 's' : ''}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {statusBadge(result.status, result.userDecision)}
                        {selectedResult?.id === result.id
                          ? <ChevronDown className="h-4 w-4 text-ink-400" />
                          : <ChevronRight className="h-4 w-4 text-ink-400" />}
                      </div>
                    </div>

                    {/* Expanded detail */}
                    {selectedResult?.id === result.id && (
                      <div className="mt-4 border-t border-ink-100 pt-4 dark:border-ink-800">
                        {/* All issues */}
                        <div className="flex flex-col gap-2">
                          {result.issues.map((issue, i) => (
                            <div key={i} className="flex items-start gap-2 rounded-lg bg-ink-50 p-3 dark:bg-ink-800/50">
                              {severityIcon(issue.severity)}
                              <div className="flex-1">
                                <div className="flex items-center gap-2">
                                  {severityBadge(issue.severity)}
                                  <Badge tone="gray">{issue.type}</Badge>
                                  {issue.confidence !== undefined && (
                                    <span className="text-xs text-ink-400">
                                      {(issue.confidence * 100).toFixed(0)}% confidence
                                    </span>
                                  )}
                                </div>
                                <p className="mt-1 text-sm text-ink-700 dark:text-paper-200">{issue.message}</p>
                                {issue.details && (
                                  <pre className="mt-1 max-h-32 overflow-auto rounded bg-ink-100 p-2 text-xs text-ink-600 dark:bg-ink-800 dark:text-paper-300">
                                    {JSON.stringify(issue.details, null, 2)}
                                  </pre>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>

                        {/* Technical metrics */}
                        <div className="mt-3 grid grid-cols-3 gap-2 text-xs sm:grid-cols-6">
                          <div>
                            <span className="text-ink-400">Duration</span>
                            <p className="font-bold">{result.metrics.durationSeconds.toFixed(1)}s</p>
                          </div>
                          <div>
                            <span className="text-ink-400">Peak</span>
                            <p className="font-bold">{(result.metrics.peakAmplitude * 100).toFixed(0)}%</p>
                          </div>
                          <div>
                            <span className="text-ink-400">Loudness</span>
                            <p className="font-bold">{result.metrics.loudnessDb?.toFixed(1) ?? '—'} dB</p>
                          </div>
                          <div>
                            <span className="text-ink-400">Silence</span>
                            <p className="font-bold">{(result.metrics.silenceRatio * 100).toFixed(0)}%</p>
                          </div>
                          <div>
                            <span className="text-ink-400">Lead Silence</span>
                            <p className="font-bold">{result.metrics.leadingSilenceSeconds.toFixed(1)}s</p>
                          </div>
                          <div>
                            <span className="text-ink-400">Trail Silence</span>
                            <p className="font-bold">{result.metrics.trailingSilenceSeconds.toFixed(1)}s</p>
                          </div>
                        </div>

                        {/* Expected script */}
                        {(result.expectedScript || loc?.spokenText) && (
                          <div className="mt-3">
                            <p className="text-xs font-semibold text-ink-500 dark:text-paper-400">Expected Script</p>
                            <p className="mt-1 rounded-lg bg-ink-50 p-2 text-sm text-ink-700 dark:bg-ink-800/50 dark:text-paper-200">
                              {result.expectedScript ?? loc?.spokenText}
                            </p>
                          </div>
                        )}

                        {/* Transcription */}
                        {result.transcription && (
                          <div className="mt-2">
                            <p className="text-xs font-semibold text-ink-500 dark:text-paper-400">Transcription</p>
                            <p className="mt-1 rounded-lg bg-ink-50 p-2 text-sm text-ink-700 dark:bg-ink-800/50 dark:text-paper-200">
                              {result.transcription}
                            </p>
                          </div>
                        )}

                        {/* Actions */}
                        <div className="mt-3 flex gap-2">
                          <Button
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); acceptResult(result.assetId, 'accepted'); }}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> Accept
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); acceptResult(result.assetId, 'false-positive'); }}
                          >
                            <SkipForward className="h-3.5 w-3.5" aria-hidden /> False Positive
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* No issues */}
          {reviewQueue.length === 0 && summary.totalAssets > 0 && (
            <Card className="flex flex-col items-center gap-3 p-8 text-center">
              <CheckCircle2 className="h-12 w-12 text-meter-500" />
              <h3 className="font-display text-lg font-semibold">All Clear</h3>
              <p className="text-sm text-ink-500 dark:text-paper-400">
                {summary.passed + summary.accepted} of {summary.totalAssets} assets passed QA.
                {summary.critical > 0 && ` ${summary.critical} critical issues were accepted.`}
              </p>
            </Card>
          )}
        </>
      )}

      {/* Settings Modal */}
      {showSettings && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setShowSettings(false)}>
          <div className="w-full max-w-md rounded-2xl border border-ink-200 bg-paper-50 p-6 shadow-xl dark:border-ink-700 dark:bg-ink-900" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-display text-lg font-bold">QA Settings</h2>
            <div className="mt-4 flex flex-col gap-3">
              <label className="flex items-center justify-between">
                <span className="text-sm">Auto Fast QA after generation</span>
                <input type="checkbox" checked={settings.autoFastQA} onChange={(e) => setSettings({ ...settings, autoFastQA: e.target.checked })} className="h-4 w-4 rounded" />
              </label>
              <label className="flex items-center justify-between">
                <span className="text-sm">Deep QA before export</span>
                <input type="checkbox" checked={settings.deepQABeforeExport} onChange={(e) => setSettings({ ...settings, deepQABeforeExport: e.target.checked })} className="h-4 w-4 rounded" />
              </label>
              <label className="flex items-center justify-between">
                <span className="text-sm">Check pronunciation</span>
                <input type="checkbox" checked={settings.checkPronunciation} onChange={(e) => setSettings({ ...settings, checkPronunciation: e.target.checked })} className="h-4 w-4 rounded" />
              </label>
              <label className="flex items-center justify-between">
                <span className="text-sm">Check clipping</span>
                <input type="checkbox" checked={settings.checkClipping} onChange={(e) => setSettings({ ...settings, checkClipping: e.target.checked })} className="h-4 w-4 rounded" />
              </label>
              <label className="flex items-center justify-between">
                <span className="text-sm">Check silence</span>
                <input type="checkbox" checked={settings.checkSilence} onChange={(e) => setSettings({ ...settings, checkSilence: e.target.checked })} className="h-4 w-4 rounded" />
              </label>
              <Field label="Strictness">
                <Select value={settings.strictness} onChange={(e) => setSettings({ ...settings, strictness: e.target.value as QASettings['strictness'] })}>
                  <option value="relaxed">Relaxed</option>
                  <option value="normal">Normal</option>
                  <option value="strict">Strict</option>
                </Select>
              </Field>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="ghost" onClick={() => setShowSettings(false)}>Cancel</Button>
                <Button onClick={saveSettings}>Save</Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
