/**
 * Seed the Milestone 6 benchmark course.
 *
 * Usage: node scripts/seed-benchmark-course.mjs
 *
 * Creates:
 *   COURSE: VoxClone Production Test
 *   Section 1 — Introduction
 *     Lecture 1 — Welcome to AI in Cybersecurity (3 slides)
 *     Lecture 2 — Course Structure Overview (3 slides)
 *   Section 2 — Technical Concepts
 *     Lecture 1 — Machine Learning Fundamentals (3 slides)
 *   Total: 2 sections, 3 lectures, 9 slides
 */

import { mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const COURSE_ROOT = join(__dirname, '..', '.data', 'courses');

// ---------------------------------------------------------------------------
// Scripts for the benchmark course
// ---------------------------------------------------------------------------

const LECTURE_SCRIPTS = {
  'welcome': `[SLIDE 1]
Welcome to this course on artificial intelligence and cybersecurity. This course is designed to take you from understanding concepts to actually applying them in real-world scenarios. Whether you are a security professional looking to understand AI, or a developer building security tools, this course will give you the foundation you need.

[SLIDE 2]
Before we begin, let me explain how this course is structured. Each section builds on the previous one, creating a comprehensive understanding of both AI fundamentals and cybersecurity principles. We start with the basics and progressively move to advanced topics.

[SLIDE 3]
The goal is not simply to finish the course. The goal is to develop skills you can confidently use in your professional career. By the end, you will understand how artificial intelligence transforms cybersecurity and how to leverage these tools effectively.`,

  'course-overview': `[SLIDE 1]
This course covers two major domains: artificial intelligence and cybersecurity. We will explore how these fields intersect and why understanding both is increasingly important in today's threat landscape.

[SLIDE 2]
In the first half of the course, we cover AI fundamentals including machine learning, neural networks, and natural language processing. These concepts form the backbone of modern security systems.

[SLIDE 3]
The second half focuses on practical cybersecurity applications. You will learn about intrusion detection, vulnerability assessment, and incident response using AI-powered tools and techniques.`,

  'ml-fundamentals': `[SLIDE 1]
Machine learning is the foundation of artificial intelligence in cybersecurity. At its core, machine learning allows systems to learn from data and identify patterns without being explicitly programmed. This capability is transformative for threat detection.

[SLIDE 2]
There are three main types of machine learning: supervised learning, where the model learns from labeled data; unsupervised learning, where it discovers patterns on its own; and reinforcement learning, where it learns through trial and error. Each type has specific applications in cybersecurity.

[SLIDE 3]
Neural networks are a particularly powerful form of machine learning inspired by the human brain. They consist of layers of interconnected nodes that process information. Deep learning, which uses multi-layered neural networks, powers many modern security tools including malware detection and anomaly identification.`,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function id(prefix) {
  return `${prefix}-${Date.now()}-${randomUUID().slice(0, 8)}`;
}

function parseScript(rawScript) {
  const blocks = [];
  const lines = rawScript.split('\n');
  let currentText = '';
  let slideNumber = 0;
  let totalSlides = 0;

  const flush = () => {
    const trimmed = currentText.trim();
    if (!trimmed) return;
    const spokenText = trimmed.replace(/\[(?:SLIDE|Slide|slide)[\s:]+\d+\]/gi, '').trim();
    const firstLine = spokenText.split('\n')[0]?.trim() ?? '';
    blocks.push({
      id: blocks.length + 1,
      type: 'slide',
      title: firstLine.slice(0, 80) || `Slide ${blocks.length + 1}`,
      rawText: trimmed,
      spokenText,
      slideNumber: slideNumber || blocks.length + 1,
      order: blocks.length + 1,
      audioStatus: 'pending',
    });
    currentText = '';
    slideNumber = 0;
  };

  for (const line of lines) {
    const slideMatch = line.trim().match(/^\[(?:SLIDE|Slide|slide)[\s:]+(\d+)\]/);
    if (slideMatch) {
      flush();
      slideNumber = parseInt(slideMatch[1], 10);
      totalSlides = Math.max(totalSlides, slideNumber);
      currentText = line.replace(/^\[(?:SLIDE|Slide|slide)[\s:]+\d+\]\s*/, '') + '\n';
      continue;
    }
    currentText += line + '\n';
  }
  flush();
  totalSlides = Math.max(totalSlides, blocks.length);
  return { blocks, totalSlides };
}

function makeLecture(rawScript, course, section, lectureTitle) {
  const { blocks, totalSlides } = parseScript(rawScript);
  return {
    id: id('lecture'),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    course,
    section,
    lecture: lectureTitle,
    rawScript,
    blocks,
    deliveryInstructions: '',
    directorPresetId: 'professional-instructor',
    masteringPreset: 'udemy-course',
    status: 'draft',
    voiceId: '',
    totalDurationSeconds: undefined,
    assembledAudioUrl: undefined,
    masteredAudioUrl: undefined,
    timingReport: undefined,
    manifest: undefined,
  };
}

function makeLectureEntry(lecture, sectionId, order, title) {
  return {
    id: lecture.id,
    order,
    title,
    sectionId,
    lecture,
    status: 'draft',
  };
}

// ---------------------------------------------------------------------------
// Build the benchmark course
// ---------------------------------------------------------------------------

async function main() {
  const courseId = id('course');
  const now = new Date().toISOString();

  // Create sections
  const section1 = {
    id: id('section'),
    order: 1,
    title: 'Section 1 — Introduction',
    lectures: [],
  };
  const section2 = {
    id: id('section'),
    order: 2,
    title: 'Section 2 — Technical Concepts',
    lectures: [],
  };

  // Create lectures
  const lec1 = makeLecture(LECTURE_SCRIPTS['welcome'], 'VoxClone Production Test', section1.title, 'Welcome to AI in Cybersecurity');
  const lec2 = makeLecture(LECTURE_SCRIPTS['course-overview'], 'VoxClone Production Test', section1.title, 'Course Structure Overview');
  const lec3 = makeLecture(LECTURE_SCRIPTS['ml-fundamentals'], 'VoxClone Production Test', section2.title, 'Machine Learning Fundamentals');

  section1.lectures = [
    makeLectureEntry(lec1, section1.id, 1, 'Welcome to AI in Cybersecurity'),
    makeLectureEntry(lec2, section1.id, 2, 'Course Structure Overview'),
  ];
  section2.lectures = [
    makeLectureEntry(lec3, section2.id, 1, 'Machine Learning Fundamentals'),
  ];

  // Create project
  const project = {
    id: courseId,
    name: 'VoxClone Production Test',
    description: 'Benchmark course for Milestone 6 — 2 sections, 3 lectures, 9 slides.',
    status: 'in-progress',
    defaults: {
      voiceId: '',
      directorPresetId: 'professional-instructor',
      deliveryInstructions: 'Professional, confident instructor. Clear and measured pace. Speak with authority but remain approachable.',
      analysisMode: 'auto',
      qualityMode: 'balanced',
      masteringPreset: 'udemy-course',
    },
    sections: [section1, section2],
    createdAt: now,
    updatedAt: now,
    voiceLocked: false,
    masteringLocked: false,
  };

  // Save
  const projectDir = join(COURSE_ROOT, courseId);
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'project.json'), JSON.stringify(project, null, 2));

  // Save glossary
  const glossary = [
    { term: 'SIEM', pronunciation: 'sihm', language: 'en-US', notes: 'Security Information and Event Management', addedAt: now, source: 'user' },
    { term: 'Nmap', pronunciation: 'en-map', language: 'en-US', notes: 'Network scanning tool', addedAt: now, source: 'user' },
    { term: 'Metasploit', pronunciation: 'met-uh-sploit', language: 'en-US', notes: 'Penetration testing framework', addedAt: now, source: 'user' },
  ];
  await writeFile(join(projectDir, 'glossary.json'), JSON.stringify(glossary, null, 2));

  console.log(`\nBenchmark course created!`);
  console.log(`  Course ID: ${courseId}`);
  console.log(`  Sections:  2`);
  console.log(`  Lectures:  3`);
  console.log(`  Slides:    9 (3 per lecture)`);
  console.log(`  Glossary:  3 entries`);
  console.log(`\n  Project saved to: ${join(projectDir, 'project.json')}`);
  console.log(`\n  Open http://localhost:3000/courses to view.\n`);
}

main().catch((err) => {
  console.error('Failed to seed benchmark course:', err);
  process.exit(1);
});
