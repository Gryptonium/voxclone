'use client';

import { useState, useEffect, useCallback } from 'react';
import type { CourseProjectData } from '@/lib/director/course-project';
import { CourseWorkspace } from './course-workspace';

interface CourseWithStats extends CourseProjectData {
  statistics: {
    totalSections: number;
    totalLectures: number;
    totalSlides: number;
    generatedSlides: number;
    totalNarrationSeconds: number;
    errors: number;
  };
}

export function CourseDashboard() {
  const [courses, setCourses] = useState<CourseWithStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [openCourseId, setOpenCourseId] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newCourseName, setNewCourseName] = useState('');
  const [newCourseDesc, setNewCourseDesc] = useState('');

  const loadCourses = useCallback(async () => {
    try {
      const res = await fetch('/api/director/course/projects');
      const data = await res.json();
      setCourses(data.projects ?? []);
    } catch (e) {
      console.error('Failed to load courses:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCourses();
  }, [loadCourses]);

  const handleCreateCourse = async () => {
    if (!newCourseName.trim()) return;
    try {
      const res = await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          name: newCourseName,
          description: newCourseDesc,
        }),
      });
      const data = await res.json();
      if (data.project) {
        setCourses((prev) => [{ ...data.project, statistics: data.project.statistics ?? { totalSections: 0, totalLectures: 0, totalSlides: 0, generatedSlides: 0, totalNarrationSeconds: 0, errors: 0 } } as CourseWithStats, ...prev]);
        setShowCreateModal(false);
        setNewCourseName('');
        setNewCourseDesc('');
        setOpenCourseId(data.project.id);
      }
    } catch (e) {
      console.error('Failed to create course:', e);
    }
  };

  const handleDeleteCourse = async (courseId: string) => {
    if (!confirm('Delete this course project? This cannot be undone.')) return;
    try {
      await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', courseId }),
      });
      setCourses((prev) => prev.filter((c) => c.id !== courseId));
    } catch (e) {
      console.error('Failed to delete course:', e);
    }
  };

  // If a course is open, show workspace
  if (openCourseId) {
    return (
      <CourseWorkspace
        courseId={openCourseId}
        onBack={() => {
          setOpenCourseId(null);
          loadCourses();
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold text-ink-900 dark:text-paper-100">
            Course Projects
          </h2>
          <p className="text-sm text-ink-500 dark:text-paper-400 mt-1">
            Manage and produce narration for entire courses
          </p>
        </div>
        <button
          onClick={() => setShowCreateModal(true)}
          className="px-4 py-2 bg-signal-600 hover:bg-signal-700 text-white rounded-lg text-sm font-medium transition-colors"
        >
          + New Course
        </button>
      </div>

      {/* Create Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white dark:bg-ink-900 rounded-xl p-6 w-full max-w-md shadow-2xl">
            <h3 className="text-lg font-semibold text-ink-900 dark:text-paper-100 mb-4">
              Create Course Project
            </h3>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-ink-700 dark:text-paper-300 mb-1">
                  Course Name
                </label>
                <input
                  value={newCourseName}
                  onChange={(e) => setNewCourseName(e.target.value)}
                  placeholder="e.g., AI in Cybersecurity"
                  className="w-full px-3 py-2 border border-ink-200 dark:border-paper-700 rounded-lg bg-white dark:bg-ink-800 text-ink-900 dark:text-paper-100"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-ink-700 dark:text-paper-300 mb-1">
                  Description (optional)
                </label>
                <input
                  value={newCourseDesc}
                  onChange={(e) => setNewCourseDesc(e.target.value)}
                  placeholder="Brief course description"
                  className="w-full px-3 py-2 border border-ink-200 dark:border-paper-700 rounded-lg bg-white dark:bg-ink-800 text-ink-900 dark:text-paper-100"
                />
              </div>
            </div>
            <div className="flex justify-end gap-3 mt-6">
              <button
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 text-ink-600 dark:text-paper-400 hover:text-ink-900 dark:hover:text-paper-100"
              >
                Cancel
              </button>
              <button
                onClick={handleCreateCourse}
                disabled={!newCourseName.trim()}
                className="px-4 py-2 bg-signal-600 hover:bg-signal-700 disabled:opacity-50 text-white rounded-lg text-sm font-medium"
              >
                Create
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Course List */}
      {loading ? (
        <div className="text-center py-12 text-ink-400 dark:text-paper-500">
          Loading courses…
        </div>
      ) : courses.length === 0 ? (
        <div className="text-center py-16 border-2 border-dashed border-ink-200 dark:border-paper-700 rounded-xl">
          <div className="text-4xl mb-3">📚</div>
          <h3 className="text-lg font-medium text-ink-700 dark:text-paper-300">
            No Course Projects
          </h3>
          <p className="text-sm text-ink-500 dark:text-paper-400 mt-2">
            Create a course to organize narration production across lectures
          </p>
          <button
            onClick={() => setShowCreateModal(true)}
            className="mt-4 px-4 py-2 bg-signal-600 hover:bg-signal-700 text-white rounded-lg text-sm"
          >
            Create First Course
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {courses.map((course) => {
            const stats = course.statistics;
            const totalSlides = stats.totalSlides || 1;
            const progress = Math.round((stats.generatedSlides / totalSlides) * 100);
            const totalLecturesReady = course.sections.reduce(
              (sum, s) => sum + s.lectures.filter((l) => l.status === 'ready').length,
              0,
            );

            return (
              <div
                key={course.id}
                className="border border-ink-200 dark:border-paper-700 rounded-xl p-5 hover:border-signal-400 dark:hover:border-signal-600 transition-colors cursor-pointer"
                onClick={() => setOpenCourseId(course.id)}
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1 min-w-0">
                    <h3 className="text-lg font-semibold text-ink-900 dark:text-paper-100 truncate">
                      {course.name}
                    </h3>
                    {course.description && (
                      <p className="text-sm text-ink-500 dark:text-paper-400 mt-1 truncate">
                        {course.description}
                      </p>
                    )}
                    <div className="flex gap-4 mt-3 text-sm text-ink-500 dark:text-paper-400">
                      <span>{stats.totalSections} Sections</span>
                      <span>{stats.totalLectures} Lectures</span>
                      <span>{stats.totalSlides} Slides</span>
                    </div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteCourse(course.id);
                    }}
                    className="text-ink-400 hover:text-red-500 dark:text-paper-500 dark:hover:text-red-400 p-1"
                    title="Delete course"
                  >
                    ✕
                  </button>
                </div>

                {/* Progress bar */}
                <div className="mt-4">
                  <div className="flex justify-between text-xs text-ink-500 dark:text-paper-400 mb-1">
                    <span>Narration</span>
                    <span>{progress}%</span>
                  </div>
                  <div className="w-full h-2 bg-ink-100 dark:bg-paper-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-signal-500 rounded-full transition-all"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>

                {/* Status line */}
                <div className="flex justify-between items-center mt-3 text-xs">
                  <div className="flex gap-3">
                    <span className="text-green-600 dark:text-green-400">
                      ✓ {totalLecturesReady} Ready
                    </span>
                    {stats.errors > 0 && (
                      <span className="text-red-600 dark:text-red-400">
                        ✗ {stats.errors} Error
                      </span>
                    )}
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpenCourseId(course.id);
                    }}
                    className="text-signal-600 dark:text-signal-400 hover:underline font-medium"
                  >
                    Open Course →
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
