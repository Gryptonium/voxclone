/**
 * VoxClone Director — Course Script Parser.
 *
 * Phase 2-3: Parses marker-tagged lecture scripts into structured
 * LectureBlock arrays. Markers are removed from spoken text.
 *
 * Supported markers:
 *   [SLIDE 1], [SLIDE 2], ...  (numbered slides)
 *   [SECTION], [INTRO], [DEMO], [QUIZ], [SUMMARY], [CONCLUSION], [TRANSITION]
 */

import type { CourseLecture, LectureBlock, SlideMarkerType } from './course-types';
import { randomUUID } from 'node:crypto';

// ---------------------------------------------------------------------------
// Marker detection
// ---------------------------------------------------------------------------

/** Pattern: [SLIDE 12], [SLIDE:12], [Slide 12], [slide 12] etc. */
const SLIDE_PATTERN = /^\[(?:SLIDE|Slide|slide)[\s:]+(\d+)\]\s*/im;

/** Pattern: [SECTION], [INTRO], [DEMO], [QUIZ], [SUMMARY], [CONCLUSION], [TRANSITION] */
const SECTION_PATTERNS: Array<{ regex: RegExp; type: SlideMarkerType }> = [
  { regex: /^\[(?:SECTION|Section|section)\]\s*/im, type: 'section' },
  { regex: /^\[(?:INTRO|Intro|intro)\]\s*/im, type: 'intro' },
  { regex: /^\[(?:DEMO|Demo|demo)\]\s*/im, type: 'demo' },
  { regex: /^\[(?:QUIZ|Quiz|quiz)\]\s*/im, type: 'quiz' },
  { regex: /^\[(?:SUMMARY|Summary|summary)\]\s*/im, type: 'summary' },
  { regex: /^\[(?:CONCLUSION|Conclusion|conclusion)\]\s*/im, type: 'conclusion' },
  { regex: /^\[(?:TRANSITION|Transition|transition)\]\s*/im, type: 'transition' },
];

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

/**
 * Parse a lecture script into structured blocks.
 *
 * Splitting strategy:
 * - First, split on [SLIDE N] markers (numbered slides)
 * - For blocks without slide markers, split on other section markers
 * - For remaining unmarked text, split on double newlines (paragraphs)
 */
export function parseCourseScript(rawScript: string): {
  blocks: Omit<import('./course-types').LectureBlock, 'id' | 'order' | 'audioStatus' | 'directorPlan'>[];
  totalSlides: number;
} {
  const lines = rawScript.split('\n');
  const blocks: Omit<import('./course-types').LectureBlock, 'id' | 'order' | 'audioStatus' | 'directorPlan'>[] = [];
  let currentText = '';
  let currentType: SlideMarkerType = 'slide';
  let currentTitle = '';
  let currentSlideNumber: number | undefined;
  let totalSlides = 0;

  const flushBlock = () => {
    const trimmed = currentText.trim();
    if (!trimmed) return;

    // Remove markers from spoken text
    const spokenText = removeMarkers(trimmed);

    // Extract title from first line or first sentence
    const firstLine = spokenText.split('\n')[0]?.trim() ?? '';
    const title = currentTitle || firstLine.slice(0, 80) || `${currentType} content`;

    blocks.push({
      type: currentType,
      title,
      rawText: trimmed,
      spokenText,
      slideNumber: currentSlideNumber,
    });

    currentText = '';
    currentTitle = '';
    currentSlideNumber = undefined;
  };

  for (const line of lines) {
    const trimmedLine = line.trim();

    // Check for slide markers
    const slideMatch = trimmedLine.match(SLIDE_PATTERN);
    if (slideMatch) {
      flushBlock();
      currentType = 'slide';
      currentSlideNumber = parseInt(slideMatch[1], 10);
      totalSlides = Math.max(totalSlides, currentSlideNumber);
      currentText = trimmedLine.replace(SLIDE_PATTERN, '') + '\n';
      continue;
    }

    // Check for section markers
    let matched = false;
    for (const { regex, type } of SECTION_PATTERNS) {
      const sectionMatch = trimmedLine.match(regex);
      if (sectionMatch) {
        flushBlock();
        currentType = type;
        currentText = trimmedLine.replace(regex, '') + '\n';
        matched = true;
        break;
      }
    }
    if (matched) continue;

    // Accumulate text
    currentText += line + '\n';
  }

  // Flush remaining text
  flushBlock();

  // Auto-number any blocks without slide numbers
  let autoSlideNum = 1;
  for (const block of blocks) {
    if (block.slideNumber === undefined && block.type === 'slide') {
      block.slideNumber = autoSlideNum++;
    }
  }

  return { blocks, totalSlides };
}

// ---------------------------------------------------------------------------
// Marker removal
// ---------------------------------------------------------------------------

/** Remove all marker tags from text for speech synthesis. */
export function removeMarkers(text: string): string {
  let result = text;
  // Remove slide markers
  result = result.replace(/\[(?:SLIDE|Slide|slide)[\s:]+\d+\]/gi, '');
  // Remove section markers
  result = result.replace(/\[(?:SECTION|Section|section|INTRO|Intro|intro|DEMO|Demo|demo|QUIZ|Quiz|quiz|SUMMARY|Summary|summary|CONCLUSION|Conclusion|conclusion|TRANSITION|Transition|transition)\]/gi, '');
  // Clean up extra whitespace
  result = result.replace(/\n{3,}/g, '\n\n').trim();
  return result;
}

// ---------------------------------------------------------------------------
// Course lecture creation
// ---------------------------------------------------------------------------

export function createCourseLecture(params: {
  rawScript: string;
  course?: string;
  section?: string;
  lecture?: string;
  deliveryInstructions?: string;
  directorPresetId?: string;
  voiceId?: string;
}): CourseLecture {
  const { blocks, totalSlides } = parseCourseScript(params.rawScript);

  const lecture: CourseLecture = {
    id: `lecture-${Date.now()}-${randomUUID().slice(0, 8)}`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    course: params.course ?? 'Untitled Course',
    section: params.section ?? 'Section 1',
    lecture: params.lecture ?? 'Untitled Lecture',
    rawScript: params.rawScript,
    blocks: blocks.map((b, i) => ({
      ...b,
      id: i + 1,
      order: i + 1,
      audioStatus: 'pending' as const,
    })),
    deliveryInstructions: params.deliveryInstructions ?? '',
    directorPresetId: params.directorPresetId,
    voiceId: params.voiceId,
    status: 'draft',
  };

  return lecture;
}

// ---------------------------------------------------------------------------
// Re-parse after script edit (Phase 15 versioning)
// ---------------------------------------------------------------------------

/**
 * Re-parse a lecture script and merge with existing blocks.
 * Preserves existing blocks that haven't changed; marks modified ones.
 */
export function reparseLectureScript(
  lecture: CourseLecture,
  newRawScript: string,
): CourseLecture {
  const { blocks: newBlocks } = parseCourseScript(newRawScript);
  const existingByOrder = new Map(lecture.blocks.map((b) => [b.order, b]));

  const merged: import('./course-types').LectureBlock[] = newBlocks.map((nb, i) => {
    const order = i + 1;
    const existing = existingByOrder.get(order);

    // If the spoken text changed, mark as modified and reset audio
    if (existing && existing.spokenText === nb.spokenText) {
      return {
        ...existing,
        order,
        // Keep existing audio
      };
    }

    // New or modified block
    return {
      ...nb,
      id: order,
      order,
      audioStatus: 'pending' as const,
      modified: !!existing, // true if block existed but text changed
      directorPlan: undefined, // clear old plan
      audioUrl: undefined,
      audioKey: undefined,
      durationSeconds: undefined,
      error: undefined,
    };
  });

  return {
    ...lecture,
    rawScript: newRawScript,
    blocks: merged,
    updatedAt: new Date().toISOString(),
    status: 'draft',
  };
}

// ---------------------------------------------------------------------------
// Markdown/TXT import helpers (Phase 13)
// ---------------------------------------------------------------------------

/** Detect if the script uses markdown headers as slide markers. */
export function detectMarkdownSlideMarkers(text: string): boolean {
  // Check for patterns like "## Slide 1" or "### Slide 1" or "# Slide 1"
  return /^#{1,3}\s+(?:Slide|slide|SLIDE)\s+\d+/m.test(text);
}

/** Convert markdown-style headers to [SLIDE N] markers. */
export function convertMarkdownToMarkers(text: string): string {
  // Replace "## Slide N" or "### Slide N" with "[SLIDE N]"
  let result = text.replace(/^#{1,3}\s+(?:Slide|slide|SLIDE)\s+(\d+)/gm, '[SLIDE $1]');
  // Replace "## Section" with "[SECTION]"
  result = result.replace(/^#{1,3}\s+Section\b/gm, '[SECTION]');
  result = result.replace(/^#{1,3}\s+Intro\b/gm, '[INTRO]');
  result = result.replace(/^#{1,3}\s+Demo\b/gm, '[DEMO]');
  result = result.replace(/^#{1,3}\s+Quiz\b/gm, '[QUIZ]');
  result = result.replace(/^#{1,3}\s+Summary\b/gm, '[SUMMARY]');
  result = result.replace(/^#{1,3}\s+Conclusion\b/gm, '[CONCLUSION]');
  return result;
}
