'use client';

import { useState, useEffect, useCallback } from 'react';
import type {
  CourseProjectData,
  CourseSection,
  CourseLectureEntry,
  ProductionQueue,
  PronunciationGlossaryEntry,
  CourseStatistics,
} from '@/lib/director/course-project';
import { CourseProductionRunnerPanel } from './course-production-runner';

interface Props {
  courseId: string;
  onBack: () => void;
}

export function CourseWorkspace({ courseId, onBack }: Props) {
  const [project, setProject] = useState<CourseProjectData | null>(null);
  const [stats, setStats] = useState<CourseStatistics | null>(null);
  const [glossary, setGlossary] = useState<PronunciationGlossaryEntry[]>([]);
  const [queue, setQueue] = useState<ProductionQueue | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'overview' | 'pronunciation' | 'import' | 'export'>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importText, setImportText] = useState('');
  const [importFilename, setImportFilename] = useState('');
  const [selectedLecture, setSelectedLecture] = useState<string | null>(null);
  const [productionRunning, setProductionRunning] = useState(false);

  const loadCourse = useCallback(async () => {
    try {
      const res = await fetch(`/api/director/course/projects?id=${courseId}`);
      const data = await res.json();
      setProject(data.project);
      setStats(data.statistics);
      setGlossary(data.glossary ?? []);
      setQueue(data.queue);
    } catch (e) {
      console.error('Failed to load course:', e);
    } finally {
      setLoading(false);
    }
  }, [courseId]);

  useEffect(() => {
    loadCourse();
  }, [loadCourse]);

  const handleSearch = async () => {
    if (!searchQuery.trim()) {
      setSearchResults([]);
      return;
    }
    try {
      const res = await fetch(
        `/api/director/course/projects?action=search&q=${encodeURIComponent(searchQuery)}&courseId=${courseId}`,
      );
      const data = await res.json();
      setSearchResults(data.results ?? []);
    } catch (e) {
      console.error('Search failed:', e);
    }
  };

  const handleBulkImport = async () => {
    if (!importText.trim()) return;

    // Parse text as a single lecture for now
    const files = [
      {
        filename: importFilename || `01-01-lecture.md`,
        content: importText,
      },
    ];

    try {
      const res = await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'bulk-import',
          courseId,
          files,
        }),
      });
      const data = await res.json();
      if (data.project) {
        setProject(data.project);
        setStats(data.project.statistics ?? null);
        setShowImportModal(false);
        setImportText('');
        setImportFilename('');
      }
    } catch (e) {
      console.error('Import failed:', e);
    }
  };

  const handleAddSection = async () => {
    const title = prompt('Section title:');
    if (!title) return;
    try {
      const res = await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add-section',
          courseId,
          title,
        }),
      });
      const data = await res.json();
      if (data.project) {
        setProject(data.project);
      }
    } catch (e) {
      console.error('Failed to add section:', e);
    }
  };

  const handleAddLecture = async (sectionId: string) => {
    const title = prompt('Lecture title:')
    const script = prompt('Paste lecture script (or leave empty):');
    if (title === null) return;
    try {
      const res = await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add-lecture',
          courseId,
          sectionId,
          title,
          script: script ?? '',
        }),
      });
      const data = await res.json();
      if (data.project) {
        setProject(data.project);
      }
    } catch (e) {
      console.error('Failed to add lecture:', e);
    }
  };

  const handleAddGlossaryEntry = async (term: string, pronunciation: string) => {
    try {
      const res = await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add-glossary',
          courseId,
          term,
          pronunciation,
          source: 'user',
        }),
      });
      const data = await res.json();
      if (data.glossary) {
        setGlossary(data.glossary);
      }
    } catch (e) {
      console.error('Failed to add glossary entry:', e);
    }
  };

  const handleScanPronunciation = async () => {
    try {
      const res = await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'scan-pronunciation', courseId }),
      });
      const data = await res.json();
      // Show results in an alert for now
      alert(
        `Found ${data.totalTerms} terms:\n` +
        `${data.known} known\n` +
        `${data.needReview} need review\n\n` +
        data.terms.filter((t: any) => !t.known).slice(0, 10).map((t: any) => `${t.term} (${t.count}x)`).join('\n'),
      );
    } catch (e) {
      console.error('Scan failed:', e);
    }
  };

  const handleBackup = async () => {
    try {
      const res = await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'backup', courseId }),
      });
      const data = await res.json();
      alert(`Backup created at ${data.backup.exportedAt}`);
    } catch (e) {
      console.error('Backup failed:', e);
    }
  };

  const handleExport = async () => {
    try {
      const res = await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'export', courseId }),
      });
      const data = await res.json();
      // Show export structure
      const tree = data.fileTree.map((e: any) => e.path).join('\n');
      alert(`Export structure:\n\n${tree}`);
    } catch (e) {
      console.error('Export failed:', e);
    }
  };

  const handleBuildQueue = async (mode: string) => {
    try {
      const res = await fetch('/api/director/course/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build-queue', courseId, mode }),
      });
      const data = await res.json();
      setQueue(data.queue);
      setProductionRunning(true);
    } catch (e) {
      console.error('Queue build failed:', e);
    }
  };

  if (loading || !project) {
    return (
      <div className="text-center py-12 text-ink-400 dark:text-paper-500">
        Loading course…
      </div>
    );
  }

  const totalSlides = stats?.totalSlides ?? 0;
  const generatedSlides = stats?.generatedSlides ?? 0;
  const progress = totalSlides > 0 ? Math.round((generatedSlides / totalSlides) * 100) : 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="text-ink-500 hover:text-ink-900 dark:text-paper-400 dark:hover:text-paper-100"
        >
          ←
        </button>
        <div className="flex-1 min-w-0">
          <h2 className="text-xl font-semibold text-ink-900 dark:text-paper-100 truncate">
            {project.name}
          </h2>
          <div className="flex gap-4 mt-1 text-sm text-ink-500 dark:text-paper-400">
            <span>{stats?.totalSections ?? 0} Sections</span>
            <span>{stats?.totalLectures ?? 0} Lectures</span>
            <span>{totalSlides} Slides</span>
          </div>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setShowImportModal(true)}
            className="px-3 py-1.5 text-sm border border-ink-200 dark:border-paper-700 rounded-lg hover:bg-ink-50 dark:hover:bg-paper-800"
          >
            Import
          </button>
          <button
            onClick={handleBackup}
            className="px-3 py-1.5 text-sm border border-ink-200 dark:border-paper-700 rounded-lg hover:bg-ink-50 dark:hover:bg-paper-800"
          >
            Backup
          </button>
          <button
            onClick={handleExport}
            className="px-3 py-1.5 text-sm border border-ink-200 dark:border-paper-700 rounded-lg hover:bg-ink-50 dark:hover:bg-paper-800"
          >
            Export
          </button>
        </div>
      </div>

      {/* Progress bar */}
      <div className="bg-white dark:bg-ink-800 border border-ink-200 dark:border-paper-700 rounded-xl p-4">
        <div className="flex justify-between text-sm mb-2">
          <span className="text-ink-600 dark:text-paper-300">Production</span>
          <span className="font-medium text-ink-900 dark:text-paper-100">{progress}%</span>
        </div>
        <div className="w-full h-3 bg-ink-100 dark:bg-paper-800 rounded-full overflow-hidden">
          <div
            className="h-full bg-signal-500 rounded-full transition-all"
            style={{ width: `${progress}%` }}
          />
        </div>
        <div className="flex justify-between mt-2 text-xs text-ink-500 dark:text-paper-400">
          <span>{generatedSlides} of {totalSlides} slides generated</span>
          <span>{stats?.totalNarrationSeconds ? `${Math.round(stats.totalNarrationSeconds / 60)}m narration` : ''}</span>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-ink-200 dark:border-paper-700">
        {(['overview', 'pronunciation', 'import', 'export'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-2 text-sm font-medium capitalize transition-colors ${
              activeTab === tab
                ? 'text-signal-600 dark:text-signal-400 border-b-2 border-signal-600 dark:border-signal-400'
                : 'text-ink-500 dark:text-paper-400 hover:text-ink-700 dark:hover:text-paper-200'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {activeTab === 'overview' && (
        <div className="space-y-4">
          {/* Search */}
          <div className="flex gap-2">
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
              placeholder="Search course content…"
              className="flex-1 px-3 py-2 border border-ink-200 dark:border-paper-700 rounded-lg bg-white dark:bg-ink-800 text-ink-900 dark:text-paper-100 text-sm"
            />
            <button
              onClick={handleSearch}
              className="px-4 py-2 text-sm bg-ink-100 dark:bg-paper-800 rounded-lg hover:bg-ink-200 dark:hover:bg-paper-700"
            >
              Search
            </button>
          </div>

          {/* Search results */}
          {searchResults.length > 0 && (
            <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded-lg p-4 space-y-2">
              <h4 className="text-sm font-medium text-amber-800 dark:text-amber-200">
                {searchResults.length} Results
              </h4>
              {searchResults.map((r, i) => (
                <div key={i} className="text-xs text-amber-700 dark:text-amber-300">
                  <span className="font-medium">[{r.matchType}]</span> {r.snippet}
                </div>
              ))}
            </div>
          )}

          {/* Production controls */}
          <div className="flex gap-2 flex-wrap">
            <button
              onClick={() => handleBuildQueue('all')}
              className="px-4 py-2 bg-signal-600 hover:bg-signal-700 text-white rounded-lg text-sm font-medium"
            >
              Generate Entire Course
            </button>
            <button
              onClick={() => handleBuildQueue('missing')}
              className="px-4 py-2 bg-ink-100 dark:bg-paper-800 hover:bg-ink-200 dark:hover:bg-paper-700 text-ink-700 dark:text-paper-200 rounded-lg text-sm"
            >
              Generate Missing
            </button>
            <button
              onClick={handleAddSection}
              className="px-4 py-2 border border-ink-200 dark:border-paper-700 rounded-lg text-sm hover:bg-ink-50 dark:hover:bg-paper-800"
            >
              + Section
            </button>
          </div>

          {/* Production Runner */}
          {productionRunning && queue && (
            <CourseProductionRunnerPanel
              queue={queue}
              courseId={courseId}
              onComplete={() => {
                setProductionRunning(false);
                loadCourse();
              }}
            />
          )}

          {/* Sections */}
          {project.sections.map((section) => (
            <SectionCard
              key={section.id}
              section={section}
              onAddLecture={() => handleAddLecture(section.id)}
              onSelectLecture={(id) => setSelectedLecture(selectedLecture === id ? null : id)}
              selectedLecture={selectedLecture}
            />
          ))}

          {project.sections.length === 0 && (
            <div className="text-center py-12 border-2 border-dashed border-ink-200 dark:border-paper-700 rounded-xl">
              <p className="text-ink-500 dark:text-paper-400">
                No sections yet. Add a section or import scripts to get started.
              </p>
            </div>
          )}
        </div>
      )}

      {activeTab === 'pronunciation' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium text-ink-900 dark:text-paper-100">
              Course Pronunciation Glossary
            </h3>
            <div className="flex gap-2">
              <button
                onClick={handleScanPronunciation}
                className="px-3 py-1.5 text-sm border border-ink-200 dark:border-paper-700 rounded-lg hover:bg-ink-50 dark:hover:bg-paper-800"
              >
                Scan Scripts
              </button>
              <button
                onClick={() => {
                  const term = prompt('Term:');
                  const pron = prompt('Pronunciation:');
                  if (term && pron) handleAddGlossaryEntry(term, pron);
                }}
                className="px-3 py-1.5 text-sm bg-signal-600 hover:bg-signal-700 text-white rounded-lg"
              >
                + Add Term
              </button>
            </div>
          </div>

          {glossary.length === 0 ? (
            <div className="text-center py-8 border-2 border-dashed border-ink-200 dark:border-paper-700 rounded-xl">
              <p className="text-ink-500 dark:text-paper-400 text-sm">
                No pronunciation entries yet. Scan scripts or add terms manually.
              </p>
            </div>
          ) : (
            <div className="border border-ink-200 dark:border-paper-700 rounded-xl overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-ink-50 dark:bg-paper-800">
                    <th className="text-left px-4 py-2 font-medium text-ink-600 dark:text-paper-300">Term</th>
                    <th className="text-left px-4 py-2 font-medium text-ink-600 dark:text-paper-300">Pronunciation</th>
                    <th className="text-left px-4 py-2 font-medium text-ink-600 dark:text-paper-300">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {glossary.map((entry, i) => (
                    <tr key={i} className="border-t border-ink-100 dark:border-paper-700">
                      <td className="px-4 py-2 font-mono text-ink-900 dark:text-paper-100">{entry.term}</td>
                      <td className="px-4 py-2 text-ink-700 dark:text-paper-200">{entry.pronunciation}</td>
                      <td className="px-4 py-2 text-ink-500 dark:text-paper-400">{entry.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeTab === 'import' && (
        <div className="space-y-4">
          <h3 className="font-medium text-ink-900 dark:text-paper-100">Bulk Script Import</h3>
          <p className="text-sm text-ink-500 dark:text-paper-400">
            Import lecture scripts as TXT or Markdown files. Use naming like <code>01-01-introduction.md</code> for automatic section/lecture mapping.
          </p>
          <div className="space-y-3">
            <input
              value={importFilename}
              onChange={(e) => setImportFilename(e.target.value)}
              placeholder="Filename (e.g., 01-01-introduction.md)"
              className="w-full px-3 py-2 border border-ink-200 dark:border-paper-700 rounded-lg bg-white dark:bg-ink-800 text-ink-900 dark:text-paper-100 text-sm"
            />
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="Paste lecture script here…&#10;&#10;[SLIDE 1]&#10;Welcome to this lecture…&#10;&#10;[SLIDE 2]&#10;Let's explore the topic…"
              className="w-full h-64 px-3 py-2 border border-ink-200 dark:border-paper-700 rounded-lg bg-white dark:bg-ink-800 text-ink-900 dark:text-paper-100 text-sm font-mono"
            />
            <button
              onClick={handleBulkImport}
              disabled={!importText.trim()}
              className="px-4 py-2 bg-signal-600 hover:bg-signal-700 disabled:opacity-50 text-white rounded-lg text-sm font-medium"
            >
              Import Script
            </button>
          </div>
        </div>
      )}

      {activeTab === 'export' && (
        <div className="space-y-4">
          <h3 className="font-medium text-ink-900 dark:text-paper-100">Course Export</h3>
          <div className="grid grid-cols-2 gap-4">
            <button
              onClick={handleExport}
              className="p-4 border border-ink-200 dark:border-paper-700 rounded-xl text-left hover:border-signal-400 transition-colors"
            >
              <div className="text-lg mb-1">📦</div>
              <div className="font-medium text-ink-900 dark:text-paper-100">Export Course Package</div>
              <div className="text-xs text-ink-500 dark:text-paper-400 mt-1">
                Manifest, scripts, timing reports, production report
              </div>
            </button>
            <button
              onClick={handleBackup}
              className="p-4 border border-ink-200 dark:border-paper-700 rounded-xl text-left hover:border-signal-400 transition-colors"
            >
              <div className="text-lg mb-1">💾</div>
              <div className="font-medium text-ink-900 dark:text-paper-100">Full Backup</div>
              <div className="text-xs text-ink-500 dark:text-paper-400 mt-1">
                Project metadata, scripts, configuration, glossary
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Import Modal */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white dark:bg-ink-900 rounded-xl p-6 w-full max-w-lg shadow-2xl">
            <h3 className="text-lg font-semibold mb-4 text-ink-900 dark:text-paper-100">
              Import Lecture Scripts
            </h3>
            <p className="text-sm text-ink-500 dark:text-paper-400 mb-4">
              Paste multiple scripts separated by filename headers, or use the Import tab for individual files.
            </p>
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={"## 01-01-introduction.md\n[SLIDE 1]\nWelcome...\n\n## 01-02-course-navigation.md\n[SLIDE 1]\nLet me show you..."}
              className="w-full h-48 px-3 py-2 border border-ink-200 dark:border-paper-700 rounded-lg bg-white dark:bg-ink-800 text-ink-900 dark:text-paper-100 text-sm font-mono"
            />
            <div className="flex justify-end gap-3 mt-4">
              <button
                onClick={() => setShowImportModal(false)}
                className="px-4 py-2 text-ink-600 dark:text-paper-400"
              >
                Cancel
              </button>
              <button
                onClick={handleBulkImport}
                disabled={!importText.trim()}
                className="px-4 py-2 bg-signal-600 hover:bg-signal-700 disabled:opacity-50 text-white rounded-lg text-sm font-medium"
              >
                Import
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section Card
// ---------------------------------------------------------------------------

function SectionCard({
  section,
  onAddLecture,
  onSelectLecture,
  selectedLecture,
}: {
  section: CourseSection;
  onAddLecture: () => void;
  onSelectLecture: (id: string) => void;
  selectedLecture: string | null;
}) {
  const readyCount = section.lectures.filter((l) => l.status === 'ready').length;

  return (
    <div className="border border-ink-200 dark:border-paper-700 rounded-xl overflow-hidden">
      <div className="bg-ink-50 dark:bg-paper-800 px-4 py-3 flex items-center justify-between">
        <div>
          <h4 className="font-medium text-ink-900 dark:text-paper-100">
            {section.title}
          </h4>
          <span className="text-xs text-ink-500 dark:text-paper-400">
            {section.lectures.length} lectures · {readyCount} ready
          </span>
        </div>
        <button
          onClick={onAddLecture}
          className="text-sm text-signal-600 dark:text-signal-400 hover:underline"
        >
          + Lecture
        </button>
      </div>

      <div className="divide-y divide-ink-100 dark:divide-paper-700">
        {section.lectures.map((entry) => (
          <LectureRow
            key={entry.id}
            entry={entry}
            isSelected={selectedLecture === entry.id}
            onClick={() => onSelectLecture(entry.id)}
          />
        ))}
        {section.lectures.length === 0 && (
          <div className="px-4 py-4 text-sm text-ink-400 dark:text-paper-500 text-center">
            No lectures yet
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lecture Row
// ---------------------------------------------------------------------------

function LectureRow({
  entry,
  isSelected,
  onClick,
}: {
  entry: CourseLectureEntry;
  isSelected: boolean;
  onClick: () => void;
}) {
  const statusIcon = {
    draft: '○',
    'needs-analysis': '○',
    analyzed: '◎',
    'needs-generation': '○',
    generating: '⟳',
    generated: '◎',
    'needs-mastering': '◎',
    mastering: '⟳',
    ready: '✓',
    modified: '⚠',
    error: '✗',
  }[entry.status] ?? '○';

  const statusColorMap: Record<string, string> = {
    ready: 'text-green-600 dark:text-green-400',
    error: 'text-red-600 dark:text-red-400',
    modified: 'text-amber-600 dark:text-amber-400',
    generating: 'text-signal-600 dark:text-signal-400',
    mastering: 'text-signal-600 dark:text-signal-400',
    analyzed: 'text-blue-600 dark:text-blue-400',
    draft: 'text-ink-400 dark:text-paper-500',
    'needs-analysis': 'text-ink-400 dark:text-paper-500',
    'needs-generation': 'text-ink-400 dark:text-paper-500',
    'needs-mastering': 'text-amber-500 dark:text-amber-400',
    generated: 'text-blue-500 dark:text-blue-400',
  };
  const statusColor = statusColorMap[entry.status] ?? 'text-ink-400 dark:text-paper-500';

  const blockCount = entry.lecture.blocks?.length ?? 0;
  const duration = entry.lecture.totalDurationSeconds;

  return (
    <div
      className={`px-4 py-3 flex items-center gap-3 cursor-pointer hover:bg-ink-50 dark:hover:bg-paper-800/50 transition-colors ${
        isSelected ? 'bg-signal-50 dark:bg-signal-900/20' : ''
      }`}
      onClick={onClick}
    >
      <span className={`text-lg ${statusColor}`}>{statusIcon}</span>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-ink-900 dark:text-paper-100 truncate">
          {entry.title}
        </div>
        <div className="text-xs text-ink-500 dark:text-paper-400">
          {blockCount} slides
          {duration ? ` · ${Math.round(duration)}s` : ''}
          {entry.overrides ? ' · Custom' : ''}
        </div>
      </div>
      <div className="text-xs text-ink-500 dark:text-paper-400 capitalize">
        {entry.status.replace(/-/g, ' ')}
      </div>
    </div>
  );
}
