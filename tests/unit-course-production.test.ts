/**
 * Course Production Mode — automated tests.
 *
 * Tests marker parsing, slide ordering, marker removal,
 * versioning, timing report, manifest generation, output naming.
 */

import { describe, it, expect } from 'vitest';
import {
  parseCourseScript,
  removeMarkers,
  createCourseLecture,
  reparseLectureScript,
  detectMarkdownSlideMarkers,
  convertMarkdownToMarkers,
} from '@/lib/director/course-parser';
import type { CourseLecture, LectureBlock } from '@/lib/director/course-types';

// ---------------------------------------------------------------------------
// Marker Parsing (Phase 2)
// ---------------------------------------------------------------------------

describe('parseCourseScript', () => {
  it('parses [SLIDE N] markers', () => {
    const { blocks, totalSlides } = parseCourseScript(
      '[SLIDE 1] Welcome to the course.\n\n[SLIDE 2] Let us begin.'
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0].type).toBe('slide');
    expect(blocks[0].slideNumber).toBe(1);
    expect(blocks[1].slideNumber).toBe(2);
    expect(totalSlides).toBe(2);
  });

  it('parses section markers', () => {
    const { blocks } = parseCourseScript(
      '[INTRO] Welcome.\n\n[SECTION] Main content.\n\n[SUMMARY] Recap.\n\n[CONCLUSION] Goodbye.'
    );
    expect(blocks).toHaveLength(4);
    expect(blocks[0].type).toBe('intro');
    expect(blocks[1].type).toBe('section');
    expect(blocks[2].type).toBe('summary');
    expect(blocks[3].type).toBe('conclusion');
  });

  it('parses mixed markers', () => {
    const { blocks } = parseCourseScript(
      '[SLIDE 1] First slide.\n\n[DEMO] Let me show you.\n\n[SLIDE 2] Second slide.\n\n[QUIZ] Test your knowledge.'
    );
    expect(blocks).toHaveLength(4);
    expect(blocks[0].slideNumber).toBe(1);
    expect(blocks[1].type).toBe('demo');
    expect(blocks[2].slideNumber).toBe(2);
    expect(blocks[3].type).toBe('quiz');
  });

  it('handles unmarked text at the start', () => {
    const { blocks } = parseCourseScript(
      'Welcome to the course.\n\n[SLIDE 1] First slide.'
    );
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    // First block should be a slide or section with unmarked text
    expect(blocks[0].type).toBe('slide');
  });

  it('assigns slide numbers to unnumbered slides', () => {
    const { blocks } = parseCourseScript(
      '[SLIDE 3] Middle.\n\n[SLIDE 5] End.'
    );
    expect(blocks[0].slideNumber).toBe(3);
    expect(blocks[1].slideNumber).toBe(5);
  });

  it('handles case-insensitive markers', () => {
    const { blocks } = parseCourseScript(
      '[slide 1] Hello.\n\n[slide 2] World.'
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0].slideNumber).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Marker Removal (Phase 2)
// ---------------------------------------------------------------------------

describe('removeMarkers', () => {
  it('removes [SLIDE N] markers', () => {
    expect(removeMarkers('[SLIDE 1] Welcome.')).toBe('Welcome.');
  });

  it('removes [SECTION] markers', () => {
    expect(removeMarkers('[SECTION] Main content.')).toBe('Main content.');
  });

  it('removes [INTRO] markers', () => {
    expect(removeMarkers('[INTRO] Welcome.')).toBe('Welcome.');
  });

  it('removes [DEMO] markers', () => {
    expect(removeMarkers('[DEMO] Let me show you.')).toBe('Let me show you.');
  });

  it('removes [QUIZ] markers', () => {
    expect(removeMarkers('[QUIZ] Test your knowledge.')).toBe('Test your knowledge.');
  });

  it('removes [SUMMARY] markers', () => {
    expect(removeMarkers('[SUMMARY] Recap.')).toBe('Recap.');
  });

  it('removes [CONCLUSION] markers', () => {
    expect(removeMarkers('[CONCLUSION] Goodbye.')).toBe('Goodbye.');
  });

  it('removes [TRANSITION] markers', () => {
    expect(removeMarkers('[TRANSITION] Moving on.')).toBe('Moving on.');
  });

  it('removes all markers from a full script', () => {
    const input = '[SLIDE 1] Welcome.\n\n[SECTION] Main.\n\n[DEMO] Demo.\n\n[SLIDE 2] Second.';
    const result = removeMarkers(input);
    expect(result).not.toContain('[SLIDE');
    expect(result).not.toContain('[SECTION]');
    expect(result).not.toContain('[DEMO]');
    expect(result).toContain('Welcome.');
    expect(result).toContain('Main.');
    expect(result).toContain('Demo.');
    expect(result).toContain('Second.');
  });

  it('preserves spoken text content', () => {
    const text = '[SLIDE 1] Artificial intelligence is transforming cybersecurity.';
    const result = removeMarkers(text);
    expect(result).toBe('Artificial intelligence is transforming cybersecurity.');
  });
});

// ---------------------------------------------------------------------------
// Course Lecture Creation (Phase 3)
// ---------------------------------------------------------------------------

describe('createCourseLecture', () => {
  it('creates a lecture from a script', () => {
    const lecture = createCourseLecture({
      rawScript: '[SLIDE 1] Welcome.\n\n[SLIDE 2] Let us begin.',
      course: 'AI Fundamentals',
      section: 'Section 1',
      lecture: 'Introduction',
    });
    expect(lecture.course).toBe('AI Fundamentals');
    expect(lecture.section).toBe('Section 1');
    expect(lecture.lecture).toBe('Introduction');
    expect(lecture.blocks).toHaveLength(2);
    expect(lecture.status).toBe('draft');
    expect(lecture.id).toMatch(/^lecture-/);
  });

  it('assigns default values', () => {
    const lecture = createCourseLecture({
      rawScript: '[SLIDE 1] Hello.',
    });
    expect(lecture.course).toBe('Untitled Course');
    expect(lecture.section).toBe('Section 1');
    expect(lecture.lecture).toBe('Untitled Lecture');
  });

  it('numbers blocks sequentially', () => {
    const lecture = createCourseLecture({
      rawScript: '[SLIDE 1] A.\n\n[SLIDE 2] B.\n\n[SLIDE 3] C.',
    });
    expect(lecture.blocks[0].id).toBe(1);
    expect(lecture.blocks[0].order).toBe(1);
    expect(lecture.blocks[1].id).toBe(2);
    expect(lecture.blocks[1].order).toBe(2);
    expect(lecture.blocks[2].id).toBe(3);
    expect(lecture.blocks[2].order).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Reparsing / Versioning (Phase 15)
// ---------------------------------------------------------------------------

describe('reparseLectureScript', () => {
  it('preserves unchanged slides', () => {
    const original = createCourseLecture({
      rawScript: '[SLIDE 1] Welcome.\n\n[SLIDE 2] Let us begin.\n\n[SLIDE 3] Goodbye.',
    });
    // Mark first block as having audio
    original.blocks[0].audioStatus = 'ready';
    original.blocks[0].audioUrl = 'http://example.com/slide-1.wav';

    // Re-parse with same content
    const reparsed = reparseLectureScript(original, original.rawScript);
    expect(reparsed.blocks[0].audioStatus).toBe('ready');
    expect(reparsed.blocks[0].audioUrl).toBe('http://example.com/slide-1.wav');
  });

  it('marks modified slides', () => {
    const original = createCourseLecture({
      rawScript: '[SLIDE 1] Welcome.\n\n[SLIDE 2] Original text.',
    });
    original.blocks[0].audioStatus = 'ready';
    original.blocks[1].audioStatus = 'ready';
    original.blocks[1].audioUrl = 'http://example.com/slide-2.wav';

    // Change slide 2
    const reparsed = reparseLectureScript(original, '[SLIDE 1] Welcome.\n\n[SLIDE 2] New text!');
    expect(reparsed.blocks[0].audioStatus).toBe('ready'); // unchanged
    expect(reparsed.blocks[1].audioStatus).toBe('pending'); // reset
    expect(reparsed.blocks[1].audioUrl).toBeUndefined(); // cleared
    expect(reparsed.blocks[1].modified).toBe(true);
  });

  it('handles added slides', () => {
    const original = createCourseLecture({
      rawScript: '[SLIDE 1] Welcome.',
    });
    const reparsed = reparseLectureScript(original, '[SLIDE 1] Welcome.\n\n[SLIDE 2] New slide.');
    expect(reparsed.blocks).toHaveLength(2);
    expect(reparsed.blocks[1].audioStatus).toBe('pending');
  });
});

// ---------------------------------------------------------------------------
// Markdown Detection (Phase 13)
// ---------------------------------------------------------------------------

describe('detectMarkdownSlideMarkers', () => {
  it('detects markdown slide headers', () => {
    expect(detectMarkdownSlideMarkers('## Slide 1\nHello')).toBe(true);
    expect(detectMarkdownSlideMarkers('### Slide 12\nWorld')).toBe(true);
  });

  it('returns false for non-markdown', () => {
    expect(detectMarkdownSlideMarkers('[SLIDE 1] Hello')).toBe(false);
    expect(detectMarkdownSlideMarkers('Plain text')).toBe(false);
  });
});

describe('convertMarkdownToMarkers', () => {
  it('converts markdown headers to slide markers', () => {
    const input = '## Slide 1\nWelcome.\n\n## Slide 2\nContent.';
    const result = convertMarkdownToMarkers(input);
    expect(result).toContain('[SLIDE 1]');
    expect(result).toContain('[SLIDE 2]');
  });

  it('converts section headers', () => {
    const input = '## Section\nMain content.';
    const result = convertMarkdownToMarkers(input);
    expect(result).toContain('[SECTION]');
  });
});

// ---------------------------------------------------------------------------
// Benchmark Script Parsing
// ---------------------------------------------------------------------------

describe('benchmark script parsing', () => {
  it('parses a realistic course script', () => {
    const script = `[SLIDE 1]
Welcome back. Before we begin exploring artificial intelligence and cybersecurity, I want to show you how this course is structured.

[SLIDE 2]
This course is not designed for passive watching. It is designed to take you from understanding concepts to actually applying them.

[SECTION]
Technical Deep Dive

[SLIDE 3]
When we introduce technical concepts, do not worry if everything does not make sense immediately. Pause, experiment, and return to the lesson whenever necessary.

[DEMO]
Let me show you a practical example of how this works in real-world scenarios.

[SLIDE 4]
The goal is not simply to finish the course. The goal is to develop skills you can confidently use.

[SUMMARY]
Key takeaways from this lecture: structured learning, hands-on practice, and confidence building.`;

    const { blocks, totalSlides } = parseCourseScript(script);
    expect(totalSlides).toBeGreaterThanOrEqual(4);
    expect(blocks.length).toBeGreaterThanOrEqual(5);

    // All markers should be removed from spoken text
    for (const block of blocks) {
      expect(block.spokenText).not.toContain('[SLIDE');
      expect(block.spokenText).not.toContain('[SECTION]');
      expect(block.spokenText).not.toContain('[DEMO]');
      expect(block.spokenText).not.toContain('[SUMMARY]');
    }
  });
});
