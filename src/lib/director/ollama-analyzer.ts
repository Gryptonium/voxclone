/**
 * VoxClone Director — Ollama Intelligent Analyzer.
 *
 * Analyzes narration scripts using local Ollama models with:
 * - Profile-based model selection (fast / balanced / deep)
 * - Profile-specific timeouts
 * - Compact system prompts for faster inference
 * - Early fallback on connection errors
 * - Progress feedback timestamps
 * - Cache keyed by model + profile
 */

import 'server-only';
import { createHash } from 'node:crypto';
import { env } from '../env';
import { log } from '../errors';
import type {
  AnalysisEngine,
  DeliveryPlan,
  DirectorOverall,
  DirectorProfile,
  DirectorSegment,
  DirectorPreset,
  OllamaHealthStatus,
  OllamaModelInfo,
  SegmentPurpose,
} from './types';
import { DIRECTOR_PROFILES, parseParamSize, selectModelForProfile } from './types';
import { analyzeScript } from './analyzer';
import {
  mapSemanticDelivery,
  validateDirectorResponse,
  type SemanticDelivery,
} from './semantic-map';

// ---------------------------------------------------------------------------
// Cache — in-memory with fingerprinting (includes profile + model)
// ---------------------------------------------------------------------------

interface CachedAnalysis {
  plan: DeliveryPlan;
  timestamp: number;
}

const analysisCache = new Map<string, CachedAnalysis>();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

function computeCacheFingerprint(
  script: string,
  instructions: string,
  presetId: string,
  model: string,
  profile: DirectorProfile,
): string {
  const data = `${script}\n---\n${instructions}\n---\n${presetId}\n---\n${model}\n---\n${profile}\n---\ndirector-v3`;
  return createHash('sha256').update(data).digest('hex').slice(0, 20);
}

function getCached(fingerprint: string): DeliveryPlan | null {
  const entry = analysisCache.get(fingerprint);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
    analysisCache.delete(fingerprint);
    return null;
  }
  return entry.plan;
}

function setCache(fingerprint: string, plan: DeliveryPlan): void {
  if (analysisCache.size > 50) {
    const oldest = [...analysisCache.entries()]
      .sort((a, b) => a[1].timestamp - b[1].timestamp)[0];
    if (oldest) analysisCache.delete(oldest[0]);
  }
  analysisCache.set(fingerprint, { plan, timestamp: Date.now() });
}

/** Clear the analysis cache (exported for tests). */
export function clearAnalysisCache(): void {
  analysisCache.clear();
}

// ---------------------------------------------------------------------------
// Progress tracking
// ---------------------------------------------------------------------------

interface ProgressEntry {
  phase: 'connecting' | 'generating' | 'parsing' | 'complete' | 'error';
  startedAt: number;
  model: string;
  profile: DirectorProfile;
}

const progressMap = new Map<string, ProgressEntry>();

export function getAnalysisProgress(id: string): ProgressEntry | null {
  return progressMap.get(id) ?? null;
}

// ---------------------------------------------------------------------------
// Ollama health detection
// ---------------------------------------------------------------------------

export async function detectOllamaHealth(): Promise<OllamaHealthStatus> {
  const base = env.OLLAMA_URL.replace(/\/+$/, '');
  if (!base) {
    return { available: false, models: [], endpoint: '', error: 'OLLAMA_URL is empty.' };
  }

  const startTime = Date.now();
  try {
    const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) {
      return {
        available: false,
        models: [],
        endpoint: base,
        error: `Ollama returned status ${res.status}`,
        latencyMs: Date.now() - startTime,
      };
    }
    const data = (await res.json()) as {
      models?: Array<{
        name: string;
        size: number;
        details?: {
          parameter_size?: string;
          family?: string;
          context_length?: number;
        };
      }>;
    };

    const models: OllamaModelInfo[] = (data.models ?? []).map((m) => ({
      name: m.name,
      size: m.size,
      parameterSize: m.details?.parameter_size ?? 'unknown',
      family: m.details?.family ?? 'unknown',
      contextLength: m.details?.context_length ?? 0,
    }));

    return {
      available: true,
      models,
      selectedModel: env.OLLAMA_MODEL,
      endpoint: base,
      latencyMs: Date.now() - startTime,
    };
  } catch (err) {
    return {
      available: false,
      models: [],
      endpoint: base,
      latencyMs: Date.now() - startTime,
      error: err instanceof Error ? err.message.slice(0, 200) : 'Connection failed',
    };
  }
}

// ---------------------------------------------------------------------------
// Compact system prompt (Phase 18 — prompt optimization)
// ---------------------------------------------------------------------------

const DIRECTOR_SYSTEM_PROMPT = `You are VoxClone Director. Analyze narration scripts and produce structured delivery plans.

Return ONLY valid JSON. No markdown, no commentary, no thinking block.

{"overall":{"style":"<one word>","pace":"<very-slow|slow|medium-slow|medium|medium-fast|fast>","energy":"<low|medium-low|medium|medium-high|high>","expressiveness":"<low|medium-low|medium|medium-high|high>"},"segments":[{"text":"<exact text>","purpose":"<purpose>","tone":"<tone>","speed":"<speed>","energy":"<energy>","emphasis":["<words>"],"pauseAfterMs":<number>,"rationale":"<concise reason>"}]}

SEGMENT PURPOSES: introduction, welcome, explanation, definition, technical-concept, key-concept, technical-term, example, comparison, question, warning, instruction, transition, summary, conclusion, call-to-action, motivational, general

RULES:
1. Split by meaning, NOT punctuation. 15-60 words per segment.
2. Pace: intro=medium, technical=slow, transitions=medium-fast, warnings=slow, conclusions=medium-slow.
3. Pauses: continuation=100-200ms, new concept=300-400ms, major transition=400-600ms, end paragraph=350-450ms.
4. Max 3-5 emphasis terms per segment.
5. Energy shifts gradually. Never jump between adjacent segments.
6. Do NOT invent engine parameters. Semantic intent only.`;

// ---------------------------------------------------------------------------
// Ollama API call with timeout and early fallback
// ---------------------------------------------------------------------------

async function callOllama(
  systemPrompt: string,
  userPrompt: string,
  timeoutMs: number,
  model: string,
): Promise<string | null> {
  const base = env.OLLAMA_URL.replace(/\/+$/, '');
  if (!base) return null;

  // Quick reachability probe (3s) — fail fast if Ollama is down
  try {
    const probe = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(3_000) });
    if (!probe.ok) {
      log('warn', 'director ollama: probe failed', { status: probe.status });
      return null;
    }
  } catch {
    log('warn', 'director ollama: unreachable');
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        system: systemPrompt,
        prompt: userPrompt,
        stream: false,
        format: 'json',
        options: { temperature: 0, num_predict: 4096, num_ctx: 16384 },
      }),
    });

    if (!res.ok) {
      log('warn', 'director ollama: http error', { status: res.status });
      return null;
    }

    const data = (await res.json()) as { message?: { content?: string }; response?: string };
    const text = data.message?.content ?? data.response;
    if (!text) return null;

    return text;
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 200) : 'unknown error';
    // Distinguish timeout from other errors for better fallback messaging
    if (message.includes('abort') || message.includes('timeout') || message.includes('aborted')) {
      log('warn', 'director ollama: timeout', { model, timeoutMs });
    } else {
      log('warn', 'director ollama: call failed', { message });
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Main analysis function
// ---------------------------------------------------------------------------

export interface OllamaAnalysisResult {
  plan: DeliveryPlan;
  source: 'ollama' | 'deterministic';
  model?: string;
  profile?: DirectorProfile;
  analysisTimeMs: number;
}

/**
 * Analyze a script using the specified engine and profile.
 * - 'intelligent': Use Ollama with selected profile; fail only on error
 * - 'auto': Use Ollama, fall back to deterministic
 * - 'deterministic': Use deterministic analyzer only
 */
export async function analyzeWithDirector(params: {
  script: string;
  deliveryInstructions: string;
  preset?: DirectorPreset;
  engine: AnalysisEngine;
  profile?: DirectorProfile;
  modelOverride?: string;
}): Promise<OllamaAnalysisResult> {
  const { script, deliveryInstructions, preset, engine } = params;
  const profile = params.profile ?? 'balanced';

  // Resolve model: prefer explicit override, then profile-based selection
  let model = params.modelOverride ?? env.OLLAMA_MODEL;

  // Deterministic mode — never touches Ollama
  if (engine === 'deterministic') {
    const startTime = Date.now();
    const plan = analyzeScript(script, deliveryInstructions, preset);
    plan.engine = 'deterministic';
    plan.profile = profile;
    plan.modelUsed = 'deterministic-v1';
    plan.analysisTimeMs = Date.now() - startTime;
    return {
      plan,
      source: 'deterministic',
      model: 'deterministic-v1',
      profile,
      analysisTimeMs: plan.analysisTimeMs,
    };
  }

  // For intelligent/auto modes, try to select the best model for the profile
  if (!params.modelOverride) {
    const health = await detectOllamaHealth();
    if (health.available && health.models.length > 0) {
      const selected = selectModelForProfile(health.models, profile, env.OLLAMA_MODEL);
      if (selected) model = selected;
    }
  }

  // Check cache (keyed by model + profile)
  const fingerprint = computeCacheFingerprint(script, deliveryInstructions, preset?.id ?? 'none', model, profile);
  const cached = getCached(fingerprint);
  if (cached) {
    log('info', 'director ollama: cache hit', { fingerprint, model, profile });
    return {
      plan: cached,
      source: cached.engine === 'deterministic' ? 'deterministic' : 'ollama',
      model: cached.modelUsed,
      profile,
      analysisTimeMs: 0,
    };
  }

  // Get profile-specific timeout
  const profileConfig = DIRECTOR_PROFILES[profile];

  // Track progress
  const progressId = `analysis-${Date.now()}`;
  progressMap.set(progressId, {
    phase: 'connecting',
    startedAt: Date.now(),
    model,
    profile,
  });

  // Try Ollama analysis
  const startTime = Date.now();
  const plan = await tryOllamaAnalysis(script, deliveryInstructions, preset, model, profile, profileConfig.timeoutMs);

  if (plan) {
    plan.cacheFingerprint = fingerprint;
    plan.profile = profile;
    setCache(fingerprint, plan);
    const analysisTimeMs = Date.now() - startTime;
    plan.analysisTimeMs = analysisTimeMs;
    progressMap.set(progressId, { phase: 'complete', startedAt: startTime, model, profile });
    log('info', 'director ollama: analysis complete', {
      segments: plan.segments.length,
      analysisTimeMs,
      model,
      profile,
    });
    return {
      plan,
      source: 'ollama',
      model,
      profile,
      analysisTimeMs,
    };
  }

  // Ollama failed
  progressMap.set(progressId, { phase: 'error', startedAt: startTime, model, profile });

  if (engine === 'intelligent') {
    // Determine specific error reason for better UX
    const elapsed = Date.now() - startTime;
    const isTimeout = elapsed >= profileConfig.timeoutMs * 0.9;
    const msg = isTimeout
      ? `Intelligent Director timed out after ${Math.round(elapsed / 1000)}s using ${model}. Try the Fast profile or check Ollama.`
      : `Ollama Director is unavailable. Check that Ollama is running and the ${model} model is loaded.`;
    throw new Error(msg);
  }

  // Auto mode — fall back to deterministic
  log('info', 'director ollama: auto fallback to deterministic', { model, profile });
  const fallbackPlan = analyzeScript(script, deliveryInstructions, preset);
  fallbackPlan.engine = 'deterministic';
  fallbackPlan.profile = profile;
  fallbackPlan.modelUsed = 'deterministic-v1 (fallback)';
  const analysisTimeMs = Date.now() - startTime;
  fallbackPlan.analysisTimeMs = analysisTimeMs;
  return {
    plan: fallbackPlan,
    source: 'deterministic',
    model: 'deterministic-v1 (fallback)',
    profile,
    analysisTimeMs,
  };
}

// ---------------------------------------------------------------------------
// Ollama analysis with validation and repair
// ---------------------------------------------------------------------------

async function tryOllamaAnalysis(
  script: string,
  deliveryInstructions: string,
  preset: DirectorPreset | undefined,
  model: string,
  profile: DirectorProfile,
  timeoutMs: number,
): Promise<DeliveryPlan | null> {
  const userPrompt = buildUserPrompt(script, deliveryInstructions);
  const profileConfig = DIRECTOR_PROFILES[profile];

  // First attempt
  const rawText = await callOllama(DIRECTOR_SYSTEM_PROMPT, userPrompt, timeoutMs, model);
  if (!rawText) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    log('warn', 'director ollama: invalid JSON from model', { rawLength: rawText.length, model });
    // Try repair with shorter timeout
    return await tryRepair(script, deliveryInstructions, preset, model, rawText, Math.min(timeoutMs, 60_000));
  }

  // Validate against schema
  const validated = validateDirectorResponse(parsed);
  if (!validated) {
    log('warn', 'director ollama: schema validation failed', { keys: Object.keys(parsed as object), model });
    return await tryRepair(script, deliveryInstructions, preset, model, rawText, Math.min(timeoutMs, 60_000));
  }

  // Map to engine delivery controls
  const { overall, segments } = mapSemanticDelivery(validated, preset);

  // Build DeliveryPlan
  const wordCount = script.split(/\s+/).length;
  const estimatedDurationSeconds = Math.round((wordCount / 150) * 60 / (overall.speed ?? 1));

  return {
    id: `plan-${Date.now()}`,
    createdAt: new Date().toISOString(),
    script,
    deliveryInstructions,
    overall,
    segments,
    estimatedDurationSeconds,
    engine: 'intelligent',
    profile,
    modelUsed: model,
  };
}

// ---------------------------------------------------------------------------
// Repair prompt for invalid outputs
// ---------------------------------------------------------------------------

async function tryRepair(
  script: string,
  deliveryInstructions: string,
  preset: DirectorPreset | undefined,
  model: string,
  failedOutput: string,
  timeoutMs: number,
): Promise<DeliveryPlan | null> {
  log('info', 'director ollama: attempting repair', { model });

  const repairPrompt = `The previous analysis had an invalid format. Here was the invalid output:\n${failedOutput.slice(0, 500)}\n\nPlease regenerate the analysis for the following script. Return ONLY the JSON object in the correct format. Common fixes:\n- Ensure all segment purpose values are from the allowed list\n- Ensure speed values are one of: very-slow, slow, medium-slow, medium, medium-fast, fast\n- Ensure energy values are one of: low, medium-low, medium, medium-high, high\n- Ensure each segment has: text, purpose, tone, speed, energy, emphasis, pauseAfterMs\n- Do NOT include a "thought" or "thinking" field\n\nOriginal script analysis request:\n${buildUserPrompt(script, deliveryInstructions)}`;

  const rawText = await callOllama(DIRECTOR_SYSTEM_PROMPT, repairPrompt, timeoutMs, model);
  if (!rawText) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    log('warn', 'director ollama: repair also produced invalid JSON');
    return null;
  }

  const validated = validateDirectorResponse(parsed);
  if (!validated) {
    log('warn', 'director ollama: repair validation also failed');
    return null;
  }

  const { overall, segments } = mapSemanticDelivery(validated, preset);
  const wordCount = script.split(/\s+/).length;
  const estimatedDurationSeconds = Math.round((wordCount / 150) * 60 / (overall.speed ?? 1));

  return {
    id: `plan-${Date.now()}`,
    createdAt: new Date().toISOString(),
    script,
    deliveryInstructions,
    overall,
    segments,
    estimatedDurationSeconds,
    engine: 'intelligent',
    modelUsed: model,
  };
}

// ---------------------------------------------------------------------------
// Prompt builder (compact)
// ---------------------------------------------------------------------------

function buildUserPrompt(script: string, deliveryInstructions: string): string {
  let prompt = 'Analyze this narration script and produce a delivery plan.\n\n';

  if (deliveryInstructions.trim()) {
    prompt += `DELIVERY INSTRUCTIONS (global preferences — incorporate into all segments):\n${deliveryInstructions.trim()}\n\n`;
  }

  prompt += `NARRATION SCRIPT:\n${script.trim()}\n\nReturn the JSON delivery plan now.`;

  return prompt;
}

// ---------------------------------------------------------------------------
// Model benchmark (Phase 12)
// ---------------------------------------------------------------------------

export interface ModelBenchmarkResult {
  model: string;
  profile: DirectorProfile;
  totalTimeMs: number;
  evalTimeMs: number;
  tokensGenerated: number;
  tokensPerSecond: number;
  validJson: boolean;
  segmentsCount: number;
  error?: string;
}

const BENCHMARK_SCRIPT = `Welcome back. Before we begin exploring artificial intelligence and cybersecurity, I want to show you how this course is structured and, more importantly, how to get the most from it. This course is not designed for passive watching. It is designed to take you from understanding concepts to actually applying them.`;

const BENCHMARK_INSTRUCTIONS = `Professional cybersecurity instructor. Confident but conversational. Speak clearly at a medium-slow pace. Slow down slightly around important technical concepts. Emphasize important terminology and use natural pauses.`;

export async function benchmarkModel(
  model: string,
  profile: DirectorProfile,
): Promise<ModelBenchmarkResult> {
  const config = DIRECTOR_PROFILES[profile];
  const userPrompt = buildUserPrompt(BENCHMARK_SCRIPT, BENCHMARK_INSTRUCTIONS);
  const startTime = Date.now();

  const rawText = await callOllama(DIRECTOR_SYSTEM_PROMPT, userPrompt, config.timeoutMs, model);

  if (!rawText) {
    return {
      model,
      profile,
      totalTimeMs: Date.now() - startTime,
      evalTimeMs: 0,
      tokensGenerated: 0,
      tokensPerSecond: 0,
      validJson: false,
      segmentsCount: 0,
      error: 'No response from Ollama',
    };
  }

  let parsed: unknown;
  let validJson = false;
  let segmentsCount = 0;
  try {
    parsed = JSON.parse(rawText);
    validJson = true;
    const validated = validateDirectorResponse(parsed);
    if (validated) {
      segmentsCount = validated.segments?.length ?? 0;
    }
  } catch {
    // invalid JSON
  }

  return {
    model,
    profile,
    totalTimeMs: Date.now() - startTime,
    evalTimeMs: 0,
    tokensGenerated: 0,
    tokensPerSecond: 0,
    validJson,
    segmentsCount,
  };
}
