'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  BookOpen,
  ChevronRight,
  FolderOpen,
  GraduationCap,
  Layers,
  Plus,
  Search,
  Trash2,
  Upload,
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
  Spinner,
  Textarea,
} from '@/components/ui';
import { useToast } from '@/components/toast';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface CourseStatistics {
  totalSections: number;
  totalLectures: number;
  totalSlides: number;
  generatedSlides: number;
  totalNarrationSeconds: number;
  totalGenerationSeconds: number;
  cacheHits: number;
  regenerations: number;
  errors: number;
}

interface CourseProjectSummary {
  id: string;
  name: string;
  description?: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  statistics: CourseStatistics;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function CourseDashboardClient() {
  const { toast } = useToast();
  const [courses, setCourses] = useState<CourseProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [newCourseName, setNewCourseName] = useState('');
  const [newCourseDesc, setNewCourseDesc] = useState('');
  const [importFiles, setImportFiles] = useState<Array<{ filename: string; content: string }>>([]);
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);

  const fetchCourses = async () => {
    try {
      const res = await api<{ projects: CourseProjectSummary[] }>('/api/director/course/projects');
      setCourses(res.projects);
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Failed to load courses.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCourses();
  }, []);

  // Filter courses by search
  const filtered = courses.filter(
    (c) =>
      c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.description?.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  // Create course
  const handleCreate = async () => {
    if (!newCourseName.trim()) return;
    setCreating(true);
    try {
      await api('/api/director/course/projects', {
        method: 'POST',
        body: { action: 'create', name: newCourseName.trim(), description: newCourseDesc.trim() || undefined },
      });
      toast('success', `Course "${newCourseName}" created.`);
      setShowCreateModal(false);
      setNewCourseName('');
      setNewCourseDesc('');
      await fetchCourses();
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Failed to create course.');
    } finally {
      setCreating(false);
    }
  };

  // Bulk import
  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    const parsed: Array<{ filename: string; content: string }> = [];
    for (const file of Array.from(files)) {
      const text = await file.text();
      parsed.push({ filename: file.name, content: text });
    }
    setImportFiles(parsed);
  };

  const handleBulkImport = async () => {
    if (importFiles.length === 0 || !newCourseName.trim()) return;
    setImporting(true);
    try {
      // Create course first
      const createRes = await api<{ project: { id: string } }>('/api/director/course/projects', {
        method: 'POST',
        body: { action: 'create', name: newCourseName.trim() },
      });

      // Then import files
      await api('/api/director/course/projects', {
        method: 'POST',
        body: { action: 'bulk-import', courseId: createRes.project.id, files: importFiles },
      });

      toast('success', `Imported ${importFiles.length} scripts into "${newCourseName}".`);
      setShowImportModal(false);
      setNewCourseName('');
      setNewCourseDesc('');
      setImportFiles([]);
      await fetchCourses();
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Import failed.');
    } finally {
      setImporting(false);
    }
  };

  // Delete course
  const handleDelete = async (courseId: string, name: string) => {
    if (!confirm(`Delete course "${name}"? This cannot be undone.`)) return;
    setDeleting(courseId);
    try {
      await api('/api/director/course/projects', {
        method: 'POST',
        body: { action: 'delete', courseId },
      });
      toast('success', `Course "${name}" deleted.`);
      await fetchCourses();
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Failed to delete.');
    } finally {
      setDeleting(null);
    }
  };

  if (loading) return <FullPageLoader label="Loading courses…" />;

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">
            Course Projects
          </h1>
          <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
            Manage multi-lecture course production. Create, import, generate, and export narrated courses.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => { setShowImportModal(true); setNewCourseName(''); setNewCourseDesc(''); setImportFiles([]); }}>
            <Upload className="h-4 w-4" aria-hidden />
            Import Scripts
          </Button>
          <Button onClick={() => { setShowCreateModal(true); setNewCourseName(''); setNewCourseDesc(''); }}>
            <Plus className="h-4 w-4" aria-hidden />
            New Course
          </Button>
        </div>
      </div>

      {/* Search */}
      {courses.length > 0 && (
        <div className="relative max-w-md">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" aria-hidden />
          <Input
            placeholder="Search courses…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9"
          />
        </div>
      )}

      {/* Course Grid */}
      {filtered.length === 0 && !searchQuery ? (
        <EmptyState
          icon={<GraduationCap className="h-10 w-10" aria-hidden />}
          title="No courses yet"
          description="Create a course project to manage multi-lecture narration production, or import existing scripts."
          action={
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setShowImportModal(true)}>
                <Upload className="h-4 w-4" aria-hidden />
                Import Scripts
              </Button>
              <Button onClick={() => setShowCreateModal(true)}>
                <Plus className="h-4 w-4" aria-hidden />
                New Course
              </Button>
            </div>
          }
        />
      ) : filtered.length === 0 ? (
        <p className="text-sm text-ink-500 dark:text-paper-400">No courses match your search.</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {filtered.map((course) => {
            const stats = course.statistics;
            const narrationPct = stats.totalSlides > 0
              ? Math.round((stats.generatedSlides / stats.totalSlides) * 100)
              : 0;
            const statusTone = course.status === 'complete' ? 'green'
              : course.status === 'error' ? 'red'
              : course.status === 'in-progress' ? 'amber' : 'gray';

            return (
              <Card key={course.id} className="flex flex-col gap-4 p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={`/courses/${course.id}`} className="group flex items-center gap-2">
                      <h2 className="font-display text-lg font-semibold tracking-tight text-ink-900 group-hover:text-signal-600 dark:text-paper-50 dark:group-hover:text-signal-400">
                        {course.name}
                      </h2>
                      <ChevronRight className="h-4 w-4 text-ink-400 transition group-hover:translate-x-0.5 group-hover:text-signal-500" aria-hidden />
                    </Link>
                    {course.description && (
                      <p className="mt-0.5 line-clamp-1 text-sm text-ink-500 dark:text-paper-400">
                        {course.description}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge tone={statusTone as any}>{course.status}</Badge>
                    <button
                      type="button"
                      onClick={(e) => { e.preventDefault(); handleDelete(course.id, course.name); }}
                      disabled={deleting === course.id}
                      className="btn-ghost !p-1.5 text-ink-400 hover:text-rec-500"
                      aria-label={`Delete ${course.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Stats */}
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-ink-50 p-2 dark:bg-ink-800/50">
                    <p className="font-display text-lg font-bold">{stats.totalSections}</p>
                    <p className="font-mono text-[10px] uppercase tracking-wider text-ink-500 dark:text-paper-400">Sections</p>
                  </div>
                  <div className="rounded-lg bg-ink-50 p-2 dark:bg-ink-800/50">
                    <p className="font-display text-lg font-bold">{stats.totalLectures}</p>
                    <p className="font-mono text-[10px] uppercase tracking-wider text-ink-500 dark:text-paper-400">Lectures</p>
                  </div>
                  <div className="rounded-lg bg-ink-50 p-2 dark:bg-ink-800/50">
                    <p className="font-display text-lg font-bold">{stats.totalSlides}</p>
                    <p className="font-mono text-[10px] uppercase tracking-wider text-ink-500 dark:text-paper-400">Slides</p>
                  </div>
                </div>

                {/* Narration progress */}
                {stats.totalSlides > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-ink-600 dark:text-paper-300">Narration</span>
                      <span className="font-mono text-ink-500 dark:text-paper-400">{narrationPct}%</span>
                    </div>
                    <Progress value={narrationPct} label={`Narration progress: ${narrationPct}%`} />
                  </div>
                )}

                {/* Duration & metadata */}
                <div className="flex items-center justify-between text-xs text-ink-500 dark:text-paper-400">
                  <span>
                    {stats.totalNarrationSeconds > 0 && (
                      <>{formatDuration(stats.totalNarrationSeconds)} narration · </>
                    )}
                    Updated {formatDate(course.updatedAt)}
                  </span>
                  {stats.errors > 0 && <Badge tone="red">{stats.errors} error{stats.errors !== 1 ? 's' : ''}</Badge>}
                </div>

                {/* Actions */}
                <div className="flex gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
                  <Link href={`/courses/${course.id}`} className="btn-primary flex-1 text-center !py-2">
                    Open Course
                  </Link>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create Course Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setShowCreateModal(false)}>
          <div className="w-full max-w-md rounded-2xl border border-ink-200 bg-paper-50 p-6 shadow-xl dark:border-ink-700 dark:bg-ink-900" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-display text-lg font-bold">Create New Course</h2>
            <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">Set up a new course project for multi-lecture narration.</p>
            <div className="mt-4 flex flex-col gap-4">
              <Field label="Course Name" required>
                <Input
                  value={newCourseName}
                  onChange={(e) => setNewCourseName(e.target.value)}
                  placeholder="e.g. AI in Cybersecurity"
                  autoFocus
                />
              </Field>
              <Field label="Description (optional)">
                <Textarea
                  value={newCourseDesc}
                  onChange={(e) => setNewCourseDesc(e.target.value)}
                  placeholder="Brief description of the course"
                  className="min-h-16"
                />
              </Field>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setShowCreateModal(false)}>Cancel</Button>
                <Button loading={creating} disabled={!newCourseName.trim()} onClick={handleCreate}>
                  <Plus className="h-4 w-4" aria-hidden />
                  Create Course
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Import Modal */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setShowImportModal(false)}>
          <div className="w-full max-w-lg rounded-2xl border border-ink-200 bg-paper-50 p-6 shadow-xl dark:border-ink-700 dark:bg-ink-900" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-display text-lg font-bold">Import Lecture Scripts</h2>
            <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
              Upload .md or .txt files. Use naming like <code className="text-xs">01-01-introduction.md</code> to auto-map to Section 1 / Lecture 1.
            </p>
            <div className="mt-4 flex flex-col gap-4">
              <Field label="Course Name" required>
                <Input
                  value={newCourseName}
                  onChange={(e) => setNewCourseName(e.target.value)}
                  placeholder="e.g. AI in Cybersecurity"
                  autoFocus
                />
              </Field>
              <Field label="Script Files">
                <input
                  type="file"
                  multiple
                  accept=".md,.txt"
                  onChange={handleFileSelect}
                  className="block w-full text-sm text-ink-600 dark:text-paper-300 file:mr-3 file:rounded-lg file:border file:border-ink-300 file:bg-paper-50 file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-ink-100 dark:file:border-ink-600 dark:file:bg-ink-800 dark:hover:file:bg-ink-700"
                />
              </Field>
              {importFiles.length > 0 && (
                <div className="max-h-40 overflow-auto rounded-lg border border-ink-200 p-2 text-xs dark:border-ink-700">
                  {importFiles.map((f) => (
                    <div key={f.filename} className="flex items-center gap-2 py-1">
                      <FolderOpen className="h-3.5 w-3.5 text-ink-400" aria-hidden />
                      <span className="font-mono text-ink-700 dark:text-paper-200">{f.filename}</span>
                      <span className="text-ink-400">({f.content.length} chars)</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setShowImportModal(false)}>Cancel</Button>
                <Button
                  loading={importing}
                  disabled={!newCourseName.trim() || importFiles.length === 0}
                  onClick={handleBulkImport}
                >
                  <Upload className="h-4 w-4" aria-hidden />
                  Import {importFiles.length > 0 ? `${importFiles.length} files` : ''}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
