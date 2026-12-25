/**
 * Director Background Enhancement Jobs
 *
 * Manages async AI enhancement of deterministic Director plans.
 * Jobs run one at a time to avoid overwhelming CPU-only Ollama.
 */

import 'server-only';
import { createHash } from 'node:crypto';
import type { DeliveryPlan, DirectorProfile } from './types';
import { DIRECTOR_PROFILES } from './types';
import { analyzeWithDirector, clearAnalysisCache } from './ollama-analyzer';
import { getPresetById } from './presets';
import { log } from '../errors';

// ---------------------------------------------------------------------------
// Job types
// ---------------------------------------------------------------------------

export type EnhanceJobStatus = 'queued' | 'analyzing' | 'complete' | 'failed' | 'cancelled';

export interface EnhanceJob {
  id: string;
  status: EnhanceJobStatus;
  /** The deterministic plan this enhancement is improving. */
  localPlan: DeliveryPlan;
  /** The enhanced plan result (when complete). */
  aiPlan: DeliveryPlan | null;
  /** Profile/model used. */
  profile: DirectorProfile;
  model?: string;
  /** Error message if failed. */
  error?: string;
  /** Timestamps. */
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
}

// ---------------------------------------------------------------------------
// Job store (in-memory, one job at a time)
// ---------------------------------------------------------------------------

const jobs = new Map<string, EnhanceJob>();
let currentJobId: string | null = null;
const MAX_QUEUED = 5;

/** Generate a unique job ID. */
function jobId(): string {
  return `enh-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Get a job by ID. */
export function getEnhanceJob(id: string): EnhanceJob | null {
  return jobs.get(id) ?? null;
}

/** Get the currently running/queued job. */
export function getCurrentEnhanceJob(): EnhanceJob | null {
  if (!currentJobId) return null;
  return jobs.get(currentJobId) ?? null;
}

/** Create a new enhancement job. Returns the job or null if queue is full. */
export function createEnhanceJob(params: {
  script: string;
  deliveryInstructions: string;
  presetId?: string;
  profile: DirectorProfile;
  localPlan: DeliveryPlan;
  modelOverride?: string;
}): EnhanceJob | null {
  // Check if a job is already running/queued
  if (currentJobId) {
    const current = jobs.get(currentJobId);
    if (current && (current.status === 'queued' || current.status === 'analyzing')) {
      log('info', 'director enhance: queue busy', { currentJobId });
      return null; // Queue full — one at a time
    }
  }

  const id = jobId();
  const job: EnhanceJob = {
    id,
    status: 'queued',
    localPlan: params.localPlan,
    aiPlan: null,
    profile: params.profile,
    createdAt: Date.now(),
  };

  jobs.set(id, job);
  currentJobId = id;

  // Clean old completed jobs (keep last 10)
  const entries = [...jobs.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
  if (entries.length > 10) {
    for (let i = 0; i < entries.length - 10; i++) {
      jobs.delete(entries[i][0]);
    }
  }

  // Start the job in the background (non-blocking)
  runEnhanceJob(id, params).catch((err) => {
    log('error', 'director enhance: unexpected error', { id, error: String(err) });
    const job = jobs.get(id);
    if (job) {
      job.status = 'failed';
      job.error = 'Unexpected error during AI enhancement.';
      job.completedAt = Date.now();
    }
  });

  return job;
}

/** Cancel a job. */
export function cancelEnhanceJob(id: string): boolean {
  const job = jobs.get(id);
  if (!job) return false;
  if (job.status === 'complete' || job.status === 'failed' || job.status === 'cancelled') {
    return false;
  }
  job.status = 'cancelled';
  job.completedAt = Date.now();
  if (currentJobId === id) currentJobId = null;
  return true;
}

// ---------------------------------------------------------------------------
// Job execution
// ---------------------------------------------------------------------------

async function runEnhanceJob(
  id: string,
  params: {
    script: string;
    deliveryInstructions: string;
    presetId?: string;
    profile: DirectorProfile;
    modelOverride?: string;
  },
): Promise<void> {
  const job = jobs.get(id);
  if (!job || job.status === 'cancelled') return;

  job.status = 'analyzing';
  job.startedAt = Date.now();
  const preset = params.presetId ? getPresetById(params.presetId) : undefined;

  log('info', 'director enhance: starting', { id, profile: params.profile });

  try {
    const result = await analyzeWithDirector({
      script: params.script,
      deliveryInstructions: params.deliveryInstructions,
      preset,
      engine: 'intelligent',
      profile: params.profile,
      modelOverride: params.modelOverride,
    });

    // Check if cancelled during analysis
    const current = jobs.get(id);
    if (!current || current.status === 'cancelled') {
      log('info', 'director enhance: cancelled during analysis', { id });
      return;
    }

    current.aiPlan = result.plan;
    current.model = result.model;
    current.status = 'complete';
    current.completedAt = Date.now();

    log('info', 'director enhance: complete', {
      id,
      segments: result.plan.segments.length,
      timeMs: current.completedAt - current.startedAt!,
      model: result.model,
    });
  } catch (err) {
    const current = jobs.get(id);
    if (!current || current.status === 'cancelled') return;

    current.status = 'failed';
    current.error = err instanceof Error ? err.message : 'AI enhancement failed.';
    current.completedAt = Date.now();

    log('warn', 'director enhance: failed', { id, error: current.error });
  } finally {
    if (currentJobId === id) currentJobId = null;
  }
}
