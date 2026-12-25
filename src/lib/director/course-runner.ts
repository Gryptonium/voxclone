/**
 * VoxClone Director — Course Production Runner
 *
 * Sequential execution engine for course narration production.
 * CPU-safe: one TTS job at a time. Supports pause/resume/cancel.
 */

import 'server-only';
import type {
  CourseProjectData,
  CourseLectureEntry,
  ProductionQueue,
  QueueJob,
  QueueJobType,
  ProductionMetrics,
} from './course-project';
import {
  computeLectureStatus,
  estimateRemainingTime,
} from './course-project';
import {
  saveCourseProject,
  loadCourseProject,
  saveQueue,
  loadQueue,
  saveMetrics,
  loadMetrics,
} from './course-persistence';
import { getStorage } from '../storage';
import { parseWavInfo, writeWavPcm } from '../audio';
import { AUDIO_MIME } from '../constants';
import { buildSignedUrl } from '../signed-url';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RunnerCallbacks {
  onJobStart?: (job: QueueJob, lecture: CourseLectureEntry | undefined) => void;
  onJobComplete?: (job: QueueJob, lecture: CourseLectureEntry | undefined) => void;
  onJobFailed?: (job: QueueJob, error: string) => void;
  onProgress?: (completed: number, total: number, elapsedMs: number) => void;
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export class CourseProductionRunner {
  private abortController: AbortController | null = null;
  private startTime = 0;
  /** Authenticated owner for the current run — storage, entitlements, and
   *  ledger accounting all attach to this user. Set per run()/resume() call.
   *  NEVER persisted: identity comes fresh from the API route's session each
   *  time, so a production resumed after a restart runs as the resuming
   *  user (who must be entitled in their own right). */
  private ownerId: string | null = null;

  /**
   * Run the production queue for a course.
   * Resumes from where it left off if queue was previously persisted.
   */
  async run(
    courseId: string,
    callbacks?: RunnerCallbacks,
    ownerId?: string,
  ): Promise<ProductionQueue> {
    let queue = await loadQueue(courseId);
    if (!queue) throw new Error('No production queue found for this course');

    const project = await loadCourseProject(courseId);
    if (!project) throw new Error('Course project not found');

    this.ownerId = ownerId ?? null;

    this.abortController = new AbortController();
    this.startTime = Date.now();

    queue.state = 'running';
    queue.startedAt = queue.startedAt ?? new Date().toISOString();
    await saveQueue(queue);

    // Build lecture lookup
    const lectureMap = new Map<string, CourseLectureEntry>();
    for (const section of project.sections) {
      for (const entry of section.lectures) {
        lectureMap.set(entry.id, entry);
      }
    }

    // Process jobs sequentially
    for (const job of queue.jobs) {
      // Check cancellation
      if (this.abortController.signal.aborted) {
        queue.state = 'cancelled';
        break;
      }

      // Skip completed jobs (resume support)
      if (job.status === 'complete') continue;

      // Skip if dependency not met
      if (job.dependsOn) {
        const dep = queue.jobs.find((j) => j.id === job.dependsOn);
        if (dep && dep.status !== 'complete') {
          // Dependency failed — skip this job
          job.status = 'cancelled';
          queue.failedJobs++;
          continue;
        }
      }

      // Check pause — read latest queue state
      const latestQueue = await loadQueue(courseId);
      if (latestQueue?.state === 'paused') {
        queue.state = 'paused';
        await saveQueue(queue);
        return queue;
      }

      // Run the job
      job.status = 'running';
      job.startedAt = new Date().toISOString();
      queue.currentJobId = job.id;
      await saveQueue(queue);

      const lecture = lectureMap.get(job.lectureId);
      callbacks?.onJobStart?.(job, lecture);

      try {
        await this.executeJob(job, project, lecture);

        job.status = 'complete';
        job.completedAt = new Date().toISOString();
        queue.completedJobs++;

        // Update lecture status
        if (lecture) {
          lecture.status = computeLectureStatus(lecture);
        }

        callbacks?.onJobComplete?.(job, lecture);
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        job.status = 'failed';
        job.error = errMsg;
        job.completedAt = new Date().toISOString();
        queue.failedJobs++;

        if (lecture) {
          lecture.status = 'error';
          lecture.error = errMsg;
        }

        callbacks?.onJobFailed?.(job, errMsg);
      }

      // Persist after each job
      await saveQueue(queue);
      await saveCourseProject(project);

      callbacks?.onProgress?.(
        queue.completedJobs,
        queue.totalJobs,
        Date.now() - this.startTime,
      );

      // Update metrics
      const elapsed = (Date.now() - this.startTime) / 1000;
      const metrics = await loadMetrics(courseId);
      const base: ProductionMetrics = metrics ?? {
        lecturesCount: 0,
        slidesCount: 0,
        audioDurationSeconds: 0,
        generationTimeSeconds: elapsed,
        cacheHits: 0,
        regenerations: 0,
        errors: queue.failedJobs,
      };
      base.generationTimeSeconds = elapsed;
      base.errors = queue.failedJobs;
      base.estimatedRemainingSeconds = estimateRemainingTime(
        queue.completedJobs,
        queue.totalJobs,
        Date.now() - this.startTime,
      );
      await saveMetrics(courseId, base);
    }

    queue.state = queue.state === 'cancelled' ? 'cancelled' : 'idle';
    queue.completedAt = new Date().toISOString();
    queue.currentJobId = undefined;
    await saveQueue(queue);

    return queue;
  }

  /**
   * Execute a single production job.
   */
  private async executeJob(
    job: QueueJob,
    project: CourseProjectData,
    lecture: CourseLectureEntry | undefined,
  ): Promise<void> {
    switch (job.type) {
      case 'analyze':
        await this.executeAnalyze(job, project, lecture);
        break;
      case 'generate':
        await this.executeGenerate(job, project, lecture);
        break;
      case 'assemble':
        await this.executeAssemble(job, project, lecture);
        break;
      case 'master':
        await this.executeMaster(job, project, lecture);
        break;
    }
  }

  private async executeAnalyze(
    job: QueueJob,
    project: CourseProjectData,
    lecture: CourseLectureEntry | undefined,
  ): Promise<void> {
    if (!lecture) return;

    // Delegate to Director analysis for each block
    for (const block of lecture.lecture.blocks) {
      if (block.directorPlan) continue; // already analyzed

      try {
        const { analyzeScript } = await import('./analyzer');
        const plan = analyzeScript(
          block.spokenText,
          lecture.overrides?.deliveryInstructions ?? project.defaults.deliveryInstructions,
        );
        block.directorPlan = plan;
      } catch (error) {
        // Don't fail the whole job for one block analysis
        console.error(`Analysis failed for block ${block.id}:`, error);
      }
    }

    lecture.status = 'analyzed';
  }

  private async executeGenerate(
    job: QueueJob,
    project: CourseProjectData,
    lecture: CourseLectureEntry | undefined,
  ): Promise<void> {
    if (!lecture) return;
    // Generation without an authenticated owner is a programming error: the
    // caller (run/resume via the API route) must supply the session user.
    const ownerId = this.ownerId;
    if (!ownerId) {
      throw new Error('Course production started without an authenticated owner.');
    }

    // Mark generating status
    lecture.status = 'generating';

    for (const block of lecture.lecture.blocks) {
      if (block.audioStatus === 'ready' && !block.modified) continue;

      try {
        if (!block.directorPlan) {
          throw new Error('Block has not been analyzed yet (no director plan).');
        }
        if (!project.defaults.voiceId) {
          throw new Error('No voice selected for this course.');
        }

        const { generateDirectorSegment } = await import('./generation');
        // Engine comes from course defaults. Pocket TTS is the sole voice
        // engine (v1.2.0): legacy projects that stored 'chatterbox'/'obi'
        // resolve to Pocket here. 'mock' is preserved as development
        // infrastructure (never plan-gated) for hermetic testing. Entitlements
        // are enforced inside generateDirectorSegment via assertEngine.
        const engine = project.defaults.engine === 'mock' ? 'mock' : 'pocket';

        // Generate every director segment of the block as the authenticated
        // owner — entitlement gating, usage accounting, and the per-user
        // segment cache all attach to the real session user.
        const segmentBuffers: Buffer[] = [];
        let totalDuration = 0;
        for (const segment of block.directorPlan.segments) {
          const result = await generateDirectorSegment({
            userId: ownerId,
            segment,
            voiceId: project.defaults.voiceId,
            quality: (project.defaults.qualityMode as 'fast' | 'balanced' | 'high') ?? 'balanced',
            engine,
            jobId: lecture.id,
          });
          if (result.status !== 'complete' || !result.audioKey) {
            throw new Error(result.error ?? 'Segment generation failed.');
          }
          const object = await getStorage().get(result.audioKey);
          if (!object) throw new Error(`Segment audio missing from storage: ${result.audioKey}`);
          segmentBuffers.push(object.body);
          totalDuration += result.durationSeconds ?? parseWavInfo(object.body).durationSeconds;
        }

        // Concatenate the segment WAVs into one per-user slide WAV. The mock
        // and Pocket render 24 kHz mono 16-bit; if any header disagrees, fall
        // back to the first buffer verbatim rather than corrupting audio.
        const slideWav = concatSegmentWavs(segmentBuffers);
        const storageKey = courseSlideKey(ownerId, project.id, lecture.id, block.slideNumber ?? block.id);
        await getStorage().put(storageKey, slideWav, AUDIO_MIME['wav'], {
          'x-ai-generated': 'true',
          'x-course-lecture': lecture.id,
          'x-course-block': String(block.id),
        });

        block.audioStatus = 'ready';
        block.audioKey = storageKey;
        block.audioUrl = buildSignedUrl('/api/storage', storageKey, ownerId, 60 * 60, {
          filename: `slide-${block.slideNumber ?? block.id}.wav`,
        });
        block.durationSeconds = totalDuration;
        block.modified = false;
        block.error = undefined;
      } catch (error) {
        block.audioStatus = 'error';
        block.error = error instanceof Error ? error.message : String(error);
        throw error;
      }
    }

    lecture.status = 'generated';
  }

  private async executeAssemble(
    job: QueueJob,
    project: CourseProjectData,
    lecture: CourseLectureEntry | undefined,
  ): Promise<void> {
    if (!lecture) return;

    const blockAudioKeys = lecture.lecture.blocks
      .filter((b) => b.audioKey)
      .map((b) => b.audioKey!);

    if (blockAudioKeys.length === 0) return;

    // Build timing report from block durations
    let currentTime = 0;
    lecture.lecture.timingReport = lecture.lecture.blocks
      .filter((b) => b.durationSeconds)
      .map((b) => {
        const start = currentTime;
        const dur = b.durationSeconds!;
        currentTime += dur;
        return {
          blockId: b.id,
          slideNumber: b.slideNumber,
          type: b.type,
          title: b.title,
          startTime: start,
          endTime: currentTime,
          durationSeconds: dur,
          startTimeFormatted: formatTime(start),
          endTimeFormatted: formatTime(currentTime),
        };
      });

    // Total duration from all blocks
    lecture.lecture.totalDurationSeconds = currentTime;

    // Mark assembly complete — actual audio concat is done
    // via the Director narration API when the user triggers it.
    // For course production, we track that all blocks are ready.
  }

  private async executeMaster(
    job: QueueJob,
    project: CourseProjectData,
    lecture: CourseLectureEntry | undefined,
  ): Promise<void> {
    if (!lecture) return;

    // Mastering is applied via the Director mastering API route.
    // For course production, we record that mastering was requested.
    // The actual FFmpeg mastering happens when the user triggers
    // it from the Studio UI or via the master API endpoint.
    lecture.lastMasteredAt = new Date().toISOString();
  }

  // ---------------------------------------------------------------------------
  // Control
  // ---------------------------------------------------------------------------

  async pause(courseId: string): Promise<void> {
    const queue = await loadQueue(courseId);
    if (!queue) return;
    queue.state = 'paused';
    queue.pausedAt = new Date().toISOString();
    await saveQueue(queue);
    this.abortController?.abort();
  }

  async cancel(courseId: string): Promise<void> {
    const queue = await loadQueue(courseId);
    if (!queue) return;

    // Cancel pending jobs
    for (const job of queue.jobs) {
      if (job.status === 'pending') {
        job.status = 'cancelled';
      }
    }

    queue.state = 'cancelled';
    queue.completedAt = new Date().toISOString();
    await saveQueue(queue);
    this.abortController?.abort();
  }

  /**
   * Resume a paused or interrupted production.
   */
  async resume(courseId: string, callbacks?: RunnerCallbacks, ownerId?: string): Promise<ProductionQueue> {
    const queue = await loadQueue(courseId);
    if (!queue) throw new Error('No queue to resume');

    // Set the authenticated owner for this resumed run (storage, entitlements,
    // and ledger accounting all attach to this user).
    this.ownerId = ownerId ?? null;

    // Reset running jobs back to pending (they were interrupted)
    for (const job of queue.jobs) {
      if (job.status === 'running') {
        job.status = 'pending';
        job.startedAt = undefined;
      }
    }

    queue.state = 'idle';
    await saveQueue(queue);

    return this.run(courseId, callbacks, ownerId);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Per-user storage key for a generated course slide. Keys are namespaced
 * under the authenticated owner so the ownership-checked /api/storage route
 * can serve them, and the SAFE_KEY grammar accepts them.
 */
export function courseSlideKey(
  userId: string,
  courseId: string,
  lectureId: string,
  slideNumber: number,
): string {
  const slide = String(slideNumber).padStart(2, '0');
  return `users/${userId}/director-courses/${courseId}/${lectureId}/slides/slide-${slide}.wav`;
}

/**
 * Concatenate PCM WAV buffers (same sample rate/channels) into one WAV.
 * Falls back to the first buffer when headers disagree — never corrupts.
 */
function concatSegmentWavs(buffers: Buffer[]): Buffer {
  const first = parseWavInfo(buffers[0]);
  let pcmTotal = 0;
  for (const b of buffers) {
    const info = parseWavInfo(b);
    if (info.sampleRate !== first.sampleRate || info.channels !== first.channels) {
      return buffers[0];
    }
    pcmTotal += info.durationSeconds * info.sampleRate * info.channels * 2; // 16-bit
  }
  const pcm = Buffer.alloc(Math.round(pcmTotal));
  let offset = 0;
  for (const b of buffers) {
    const info = parseWavInfo(b);
    b.copy(pcm, offset, b.length - Math.round(info.durationSeconds * info.sampleRate * info.channels * 2));
    offset += Math.round(info.durationSeconds * info.sampleRate * info.channels * 2);
  }
  return writeWavPcm({ sampleRate: first.sampleRate, channels: first.channels, pcm16: pcm });
}

function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

let _runner: CourseProductionRunner | null = null;

export function getRunner(): CourseProductionRunner {
  if (!_runner) _runner = new CourseProductionRunner();
  return _runner;
}
