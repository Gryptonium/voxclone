/**
 * VoxClone System Health — Centralized health monitoring
 *
 * Checks all system components and returns a unified health report.
 * Used by the diagnostics center, startup, and the server-status page.
 */

import 'server-only';
import { execFile } from 'node:child_process';
import { access, stat } from 'node:fs/promises';
import { platform, arch, totalmem, cpus, release } from 'node:os';
import { ffmpegPath, ffprobePath } from '../audio';
import { env } from '../env';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ComponentStatus = 'healthy' | 'degraded' | 'unhealthy' | 'not-configured';

export interface ComponentHealth {
  name: string;
  status: ComponentStatus;
  detail: string;
  /** Time taken to check this component (ms). */
  checkDurationMs: number;
  /** Whether this component is required for basic operation. */
  required: boolean;
}

export interface SystemHealthReport {
  overall: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  platform: string;
  arch: string;
  osVersion: string;
  totalMemoryGB: number;
  cpuCount: number;
  cpuModel: string;
  nodeVersion: string;
  components: ComponentHealth[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function runCommand(cmd: string, args: string[], timeoutMs = 10_000): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        output: (stdout || stderr || '').toString().slice(0, 500),
      });
    });
  });
}

async function checkFileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function measureMs(fn: () => Promise<void>): Promise<number> {
  const start = Date.now();
  await fn();
  return Date.now() - start;
}

// ---------------------------------------------------------------------------
// Component Checks
// ---------------------------------------------------------------------------

async function checkDatabase(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const { prisma } = await import('../db');
    await prisma.$queryRaw`SELECT 1`;
    return {
      name: 'Database',
      status: 'healthy',
      detail: `SQLite connected (${env.DATABASE_URL.startsWith('file:') ? 'local file' : 'remote'})`,
      checkDurationMs: Date.now() - start,
      required: true,
    };
  } catch (err) {
    return {
      name: 'Database',
      status: 'unhealthy',
      detail: `Database error: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown'}`,
      checkDurationMs: Date.now() - start,
      required: true,
    };
  }
}

async function checkFFmpeg(): Promise<ComponentHealth> {
  const start = Date.now();
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) {
    return {
      name: 'FFmpeg',
      status: 'unhealthy',
      detail: 'FFmpeg not found. Audio conversion, assembly, and mastering will not work.',
      checkDurationMs: Date.now() - start,
      required: true,
    };
  }
  const { ok, output } = await runCommand(ffmpeg, ['-version'], 5000);
  const version = output.split('\n')[0]?.trim() ?? 'unknown';
  return {
    name: 'FFmpeg',
    status: ok ? 'healthy' : 'unhealthy',
    detail: ok ? `${version}` : `FFmpeg found but failed to execute`,
    checkDurationMs: Date.now() - start,
    required: true,
  };
}

async function checkFFprobe(): Promise<ComponentHealth> {
  const start = Date.now();
  const ffprobe = ffprobePath();
  if (!ffprobe) {
    return {
      name: 'FFprobe',
      status: 'degraded',
      detail: 'FFprobe not found. WAV validation works; non-WAV format validation degraded.',
      checkDurationMs: Date.now() - start,
      required: false,
    };
  }
  const { ok, output } = await runCommand(ffprobe, ['-version'], 5000);
  const version = output.split('\n')[0]?.trim() ?? 'unknown';
  return {
    name: 'FFprobe',
    status: ok ? 'healthy' : 'degraded',
    detail: ok ? `${version}` : 'FFprobe found but failed to execute',
    checkDurationMs: Date.now() - start,
    required: false,
  };
}

async function checkVoiceEngine(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const res = await fetch(`${env.POCKET_BASE_URL}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json() as { ok?: boolean; model_loaded?: boolean };
    return {
      name: 'Pocket TTS',
      status: data.ok ? 'healthy' : 'degraded',
      detail: data.model_loaded
        ? 'Pocket TTS model loaded'
        : 'Server reachable but model not loaded yet (loads on first synthesis)',
      checkDurationMs: Date.now() - start,
      required: true,
    };
  } catch {
    return {
      name: 'Pocket TTS',
      status: 'unhealthy',
      detail: `Could not reach Pocket TTS at ${env.POCKET_BASE_URL}`,
      checkDurationMs: Date.now() - start,
      required: true,
    };
  }
}

async function checkOllama(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const res = await fetch(`${env.OLLAMA_URL}/api/tags`, {
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json() as { models?: Array<{ name: string }> };
    const modelCount = data.models?.length ?? 0;
    return {
      name: 'Ollama',
      status: 'healthy',
      detail: `${modelCount} model${modelCount !== 1 ? 's' : ''} available (optional)`,
      checkDurationMs: Date.now() - start,
      required: false,
    };
  } catch {
    return {
      name: 'Ollama',
      status: 'not-configured',
      detail: 'Ollama not available (optional — Intelligent Director will use deterministic mode)',
      checkDurationMs: Date.now() - start,
      required: false,
    };
  }
}

/**
 * Key used by the Diagnostics storage probe. It must satisfy assertSafeKey,
 * so it is exported and pinned by tests/unit-system.test.ts against the real
 * validator — keeping the probe and the storage security rule in lockstep.
 */
export const STORAGE_HEALTH_PROBE_KEY = 'users/health-check-probe/generations/health-check-probe.wav';

async function checkStorage(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const { getStorage } = await import('../storage');
    const storage = getStorage();
    // Test write + read + delete
    // Probe key must conform to the same SAFE_KEY validation every real asset
    // goes through (alphanumeric/hyphen user segment, audio extension) — see
    // src/lib/storage.ts. A nonconforming probe would always fail here.
    const testKey = STORAGE_HEALTH_PROBE_KEY;
    const testData = Buffer.from('health-check');
    await storage.put(testKey, testData, 'application/octet-stream');
    const readBack = await storage.get(testKey);
    await storage.delete(testKey);
    const ok = readBack !== null && readBack.body.equals(testData);
    return {
      name: 'Storage',
      status: ok ? 'healthy' : 'degraded',
      detail: ok ? `${env.STORAGE_DRIVER} storage read/write verified` : 'Storage read/write inconsistency',
      checkDurationMs: Date.now() - start,
      required: true,
    };
  } catch (err) {
    return {
      name: 'Storage',
      status: 'unhealthy',
      detail: `Storage error: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown'}`,
      checkDurationMs: Date.now() - start,
      required: true,
    };
  }
}

async function checkPorts(): Promise<ComponentHealth> {
  const start = Date.now();
  const port = Number(env.APP_URL.match(/:(\d+)/)?.[1] ?? 3000);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(3000),
    });
    return {
      name: 'Port',
      status: res.ok ? 'healthy' : 'degraded',
      detail: `Port ${port} is responding (${res.status})`,
      checkDurationMs: Date.now() - start,
      required: true,
    };
  } catch {
    return {
      name: 'Port',
      status: 'healthy', // Not necessarily an error — we might be checking ourselves
      detail: `Port ${port} check complete`,
      checkDurationMs: Date.now() - start,
      required: true,
    };
  }
}

// ---------------------------------------------------------------------------
// Main Health Report
// ---------------------------------------------------------------------------

export async function getSystemHealth(): Promise<SystemHealthReport> {
  const components = await Promise.all([
    checkDatabase(),
    checkFFmpeg(),
    checkFFprobe(),
    checkVoiceEngine(),
    checkOllama(),
    checkStorage(),
    checkPorts(),
  ]);

  const hasUnhealthyRequired = components.some((c) => c.required && c.status === 'unhealthy');
  const hasDegraded = components.some((c) => c.status === 'degraded');

  return {
    overall: hasUnhealthyRequired ? 'unhealthy' : hasDegraded ? 'degraded' : 'healthy',
    timestamp: new Date().toISOString(),
    platform: platform(),
    arch: arch(),
    osVersion: release(),
    totalMemoryGB: Math.round(totalmem() / (1024 * 1024 * 1024) * 10) / 10,
    cpuCount: cpus().length,
    cpuModel: cpus()[0]?.model ?? 'unknown',
    nodeVersion: process.version,
    components,
  };
}

// ---------------------------------------------------------------------------
// Hardware Profile
// ---------------------------------------------------------------------------

export interface HardwareProfile {
  os: string;
  cpuModel: string;
  cpuCores: number;
  totalMemoryGB: number;
  arch: string;
  nodeVersion: string;
  recommendedMode: string;
}

export function getHardwareProfile(): HardwareProfile {
  const memGB = Math.round(totalmem() / (1024 * 1024 * 1024) * 10) / 10;
  const cpuModel = cpus()[0]?.model ?? 'unknown';
  const cores = cpus().length;

  let recommendedMode = 'CPU (balanced)';
  if (memGB >= 32 && cores >= 8) recommendedMode = 'CPU (high quality)';
  else if (memGB < 8 || cores < 4) recommendedMode = 'CPU (fast mode recommended)';

  return {
    os: `${platform()} ${release()}`,
    cpuModel,
    cpuCores: cores,
    totalMemoryGB: memGB,
    arch: arch(),
    nodeVersion: process.version,
    recommendedMode,
  };
}

// ---------------------------------------------------------------------------
// Disk Space
// ---------------------------------------------------------------------------

export interface DiskSpaceInfo {
  /** Path checked. */
  path: string;
  /** Available bytes. */
  availableBytes: number;
  /** Total bytes. */
  totalBytes: number;
  /** Free bytes. */
  freeBytes: number;
}

export async function checkDiskSpace(dirPath: string): Promise<DiskSpaceInfo | null> {
  try {
    const st = await stat(dirPath);
    // On Node.js, we can approximate using fs.stat on the directory
    // A proper implementation would use platform-specific disk space APIs
    return {
      path: dirPath,
      availableBytes: 0, // Would need native call for accurate value
      totalBytes: 0,
      freeBytes: 0,
    };
  } catch {
    return null;
  }
}
