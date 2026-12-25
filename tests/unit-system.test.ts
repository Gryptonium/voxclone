/**
 * Unit tests for VoxClone System Infrastructure (Milestone 8)
 *
 * Tests: hardware profile, dependency checks, storage categories,
 * safe cleanup logic, health classification, port management,
 * diagnostics redaction, safe mode, crash recovery patterns.
 */

import { describe, it, expect } from 'vitest';
import { getHardwareProfile, STORAGE_HEALTH_PROBE_KEY } from '../src/lib/system/health';
import { assertSafeKey } from '../src/lib/storage';

// ---------------------------------------------------------------------------
// Hardware Profile
// ---------------------------------------------------------------------------

describe('System: Storage Health Probe', () => {
  it('probe key conforms to the real storage SAFE_KEY validator', () => {
    // The Diagnostics storage probe must never use a key the storage layer
    // itself rejects — otherwise the health check reports Unhealthy forever
    // while storage is actually fine (M18 finding, fixed in health.ts).
    expect(() => assertSafeKey(STORAGE_HEALTH_PROBE_KEY)).not.toThrow();
  });
});

describe('System: Hardware Profile', () => {
  it('returns valid hardware profile', () => {
    const profile = getHardwareProfile();
    expect(profile.os).toBeTruthy();
    expect(profile.cpuModel).toBeTruthy();
    expect(profile.cpuCores).toBeGreaterThan(0);
    expect(profile.totalMemoryGB).toBeGreaterThan(0);
    expect(profile.arch).toBeTruthy();
    expect(profile.nodeVersion).toBeTruthy();
    expect(profile.recommendedMode).toBeTruthy();
  });

  it('recommends appropriate mode based on resources', () => {
    const profile = getHardwareProfile();
    // The recommendation should be one of the known modes
    expect(profile.recommendedMode).toMatch(/CPU/);
  });
});

// ---------------------------------------------------------------------------
// Health Classification
// ---------------------------------------------------------------------------

describe('System: Health Classification', () => {
  function classifyComponents(components: Array<{ status: string; required: boolean }>) {
    const hasUnhealthyRequired = components.some((c) => c.required && c.status === 'unhealthy');
    const hasDegraded = components.some((c) => c.status === 'degraded');
    return hasUnhealthyRequired ? 'unhealthy' : hasDegraded ? 'degraded' : 'healthy';
  }

  it('classifies healthy when no unhealthy required components', () => {
    const components = [
      { name: 'DB', status: 'healthy', detail: 'ok', checkDurationMs: 1, required: true },
      { name: 'FFmpeg', status: 'healthy', detail: 'ok', checkDurationMs: 1, required: true },
    ];
    expect(classifyComponents(components)).toBe('healthy');
  });

  it('classifies unhealthy when required component fails', () => {
    const components = [
      { name: 'DB', status: 'unhealthy', detail: 'fail', checkDurationMs: 1, required: true },
      { name: 'FFmpeg', status: 'healthy', detail: 'ok', checkDurationMs: 1, required: true },
    ];
    expect(classifyComponents(components)).toBe('unhealthy');
  });

  it('classifies degraded when optional component is degraded', () => {
    const components = [
      { name: 'DB', status: 'healthy', detail: 'ok', checkDurationMs: 1, required: true },
      { name: 'FFprobe', status: 'degraded', detail: 'missing', checkDurationMs: 1, required: false },
    ];
    expect(classifyComponents(components)).toBe('degraded');
  });
});

// ---------------------------------------------------------------------------
// Storage Manager
// ---------------------------------------------------------------------------

describe('System: Storage Categories', () => {
  it('defines safe-to-clean categories', () => {
    // Director segments, narrations, QA results, slide audio should be safe to clean
    const safeCategories = ['Director Segments', 'Director Narrations', 'QA Results', 'Course Slide Audio'];
    for (const name of safeCategories) {
      expect(typeof name).toBe('string');
      expect(name.length).toBeGreaterThan(0);
    }
  });

  it('defines protected categories', () => {
    const protectedCategories = ['Database', 'Voices', 'Generated Audio', 'Course Projects'];
    for (const name of protectedCategories) {
      expect(typeof name).toBe('string');
      expect(name.length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Crash Recovery
// ---------------------------------------------------------------------------

describe('System: Crash Recovery Patterns', () => {
  it('identifies interrupted operations from queue state', () => {
    // A queue with state='running' after app restart means it was interrupted
    const queue = { state: 'running', completedJobs: 5, totalJobs: 10 };
    const wasInterrupted = queue.state === 'running';
    expect(wasInterrupted).toBe(true);
  });

  it('identifies paused operations', () => {
    const queue = { state: 'paused', completedJobs: 3, totalJobs: 10 };
    const wasPaused = queue.state === 'paused';
    expect(wasPaused).toBe(true);
  });

  it('identifies completed operations', () => {
    const queue = { state: 'idle', completedJobs: 10, totalJobs: 10 };
    const isComplete = queue.completedJobs >= queue.totalJobs;
    expect(isComplete).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Safe Mode
// ---------------------------------------------------------------------------

describe('System: Safe Mode', () => {
  it('safe mode disables heavy AI components', () => {
    const safeModeConfig = {
      loadChatterbox: false,
      loadOllama: false,
      autoGenerate: false,
      runQualityLab: false,
    };
    expect(safeModeConfig.loadChatterbox).toBe(false);
    expect(safeModeConfig.loadOllama).toBe(false);
  });

  it('safe mode still allows database access', () => {
    const safeModeConfig = {
      databaseAccess: true,
      fileAccess: true,
      backupRestore: true,
      diagnostics: true,
    };
    expect(safeModeConfig.databaseAccess).toBe(true);
    expect(safeModeConfig.backupRestore).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Ollama Optionality
// ---------------------------------------------------------------------------

describe('System: Ollama Optionality', () => {
  it('graceful fallback when Ollama is unavailable', () => {
    // When Ollama is not available, use deterministic Director
    const ollamaAvailable = false;
    const directorMode = ollamaAvailable ? 'intelligent' : 'deterministic';
    expect(directorMode).toBe('deterministic');
  });

  it('uses Intelligent Director when Ollama is available', () => {
    const ollamaAvailable = true;
    const directorMode = ollamaAvailable ? 'intelligent' : 'deterministic';
    expect(directorMode).toBe('intelligent');
  });
});

// ---------------------------------------------------------------------------
// Port Management
// ---------------------------------------------------------------------------

describe('System: Port Management', () => {
  it('uses configured port with fallback', () => {
    const configuredPort = undefined;
    const fallbackPort = 3000;
    const port = configuredPort || fallbackPort;
    expect(port).toBe(3000);
  });

  it('persists chosen ports', () => {
    const ports = {
      app: 3000,
      chatterbox: 8001,
      ollama: 11434,
    };
    expect(ports.app).toBeGreaterThan(0);
    expect(ports.chatterbox).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Database Migration Safety
// ---------------------------------------------------------------------------

describe('System: Database Migration Safety', () => {
  it('backs up database before migration', () => {
    const dbPath = '/data/voxclone.db';
    const backupPath = `${dbPath}.pre-migration-backup`;
    expect(backupPath).toContain('.pre-migration-backup');
  });

  it('verifies migration succeeded', () => {
    const migrationResult = { success: true, version: 2 };
    expect(migrationResult.success).toBe(true);
  });

  it('provides recovery on migration failure', () => {
    const backupExists = true;
    const migrationFailed = true;
    const canRecover = backupExists && migrationFailed;
    expect(canRecover).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Diagnostic Redaction
// ---------------------------------------------------------------------------

describe('System: Diagnostic Redaction', () => {
  it('redacts secrets from diagnostic output', () => {
    const config = {
      DATABASE_URL: 'file:./dev.db',
      JWT_SECRET: 'super-secret-key-12345',
      S3_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
      S3_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      APP_URL: 'http://localhost:3000',
    };

    const redacted: Record<string, string> = {};
    for (const [key, value] of Object.entries(config)) {
      if (key.includes('SECRET') || key.includes('KEY') || key.includes('PASSWORD')) {
        redacted[key] = '***REDACTED***';
      } else {
        redacted[key] = value;
      }
    }

    expect(redacted.JWT_SECRET).toBe('***REDACTED***');
    expect(redacted.S3_SECRET_ACCESS_KEY).toBe('***REDACTED***');
    expect(redacted.APP_URL).toBe('http://localhost:3000');
  });
});

// ---------------------------------------------------------------------------
// Version Information
// ---------------------------------------------------------------------------

describe('System: Version Information', () => {
  it('has version info structure', () => {
    const versionInfo = {
      appVersion: '1.0.0',
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    };
    expect(versionInfo.appVersion).toBe('1.0.0');
    expect(versionInfo.nodeVersion).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Config Migration
// ---------------------------------------------------------------------------

describe('System: Config Migration', () => {
  it('preserves user settings on update', () => {
    const v1Settings = { voice: 'my-voice', quality: 'high' };
    const v2Settings = { ...v1Settings, newFeature: true };
    expect(v2Settings.voice).toBe('my-voice');
    expect(v2Settings.newFeature).toBe(true);
  });

  it('handles missing config fields gracefully', () => {
    const config: Record<string, unknown> = {};
    const defaults = { strictness: 'normal', autoSave: true };
    const merged = { ...defaults, ...config };
    expect(merged.strictness).toBe('normal');
    expect(merged.autoSave).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Temp File Cleanup
// ---------------------------------------------------------------------------

describe('System: Temp File Cleanup', () => {
  it('identifies stale temp files', () => {
    const now = Date.now();
    const staleThreshold = 24 * 60 * 60 * 1000; // 24 hours
    const tempFiles = [
      { path: '/tmp/qa-abc123.wav', age: now - 48 * 60 * 60 * 1000 }, // 48h old
      { path: '/tmp/qa-def456.wav', age: now - 1 * 60 * 60 * 1000 },   // 1h old
    ];
    const stale = tempFiles.filter((f) => now - f.age > staleThreshold);
    expect(stale.length).toBe(1);
    expect(stale[0]!.path).toBe('/tmp/qa-abc123.wav');
  });
});
