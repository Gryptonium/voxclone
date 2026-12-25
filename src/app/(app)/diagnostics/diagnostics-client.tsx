'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  HardDrive,
  Info,
  RefreshCw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api, ApiClientError, formatBytes } from '@/lib/client';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  FullPageLoader,
  Progress,
  Select,
  Spinner,
} from '@/components/ui';
import { useToast } from '@/components/toast';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ComponentHealth {
  name: string;
  status: 'healthy' | 'degraded' | 'unhealthy' | 'not-configured';
  detail: string;
  checkDurationMs: number;
  required: boolean;
}

interface SystemHealthReport {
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

interface HardwareProfile {
  os: string;
  cpuModel: string;
  cpuCores: number;
  totalMemoryGB: number;
  arch: string;
  nodeVersion: string;
  recommendedMode: string;
}

interface StorageCategory {
  name: string;
  path: string;
  sizeBytes: number;
  safeToClean: boolean;
  description: string;
}

interface StorageReport {
  categories: StorageCategory[];
  totalBytes: number;
  timestamp: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function statusIcon(status: ComponentHealth['status']) {
  switch (status) {
    case 'healthy': return <CheckCircle2 className="h-5 w-5 text-meter-500" />;
    case 'degraded': return <AlertTriangle className="h-5 w-5 text-signal-500" />;
    case 'unhealthy': return <XCircle className="h-5 w-5 text-rec-500" />;
    case 'not-configured': return <Info className="h-5 w-5 text-ink-400" />;
  }
}

function statusBadge(status: ComponentHealth['status']) {
  switch (status) {
    case 'healthy': return <Badge tone="green">Healthy</Badge>;
    case 'degraded': return <Badge tone="amber">Degraded</Badge>;
    case 'unhealthy': return <Badge tone="red">Unhealthy</Badge>;
    case 'not-configured': return <Badge tone="gray">Not Configured</Badge>;
  }
}

function overallBadge(overall: SystemHealthReport['overall']) {
  switch (overall) {
    case 'healthy': return <Badge tone="green">All Systems Healthy</Badge>;
    case 'degraded': return <Badge tone="amber">Degraded</Badge>;
    case 'unhealthy': return <Badge tone="red">Issues Detected</Badge>;
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function DiagnosticsClient() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [health, setHealth] = useState<SystemHealthReport | null>(null);
  const [hardware, setHardware] = useState<HardwareProfile | null>(null);
  const [storage, setStorage] = useState<StorageReport | null>(null);
  const [runningCheck, setRunningCheck] = useState(false);
  const [cleaning, setCleaning] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const res = await api<{
        health: SystemHealthReport;
        hardware: HardwareProfile;
        storage: StorageReport;
      }>('/api/system');
      setHealth(res.health);
      setHardware(res.hardware);
      setStorage(res.storage);
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Failed to load system info.');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const runCheck = async () => {
    setRunningCheck(true);
    try {
      const res = await api<{ health: SystemHealthReport }>('/api/system?action=health');
      setHealth(res.health);
      toast('success', 'System check complete.');
    } catch (err) {
      toast('error', 'Health check failed.');
    } finally {
      setRunningCheck(false);
    }
  };

  const handleCleanup = async (category: string) => {
    if (!confirm(`Clean ${category}? This removes cached/regenerable data.`)) return;
    setCleaning(category);
    try {
      const res = await api<{ result: { freedBytes: number; success: boolean; error?: string } }>('/api/system', {
        method: 'POST',
        body: { action: 'cleanup', category },
      });
      if (res.result.success) {
        toast('success', `Freed ${formatBytes(res.result.freedBytes)} from ${category}.`);
        await fetchData();
      } else {
        toast('error', res.result.error ?? 'Cleanup failed.');
      }
    } catch (err) {
      toast('error', 'Cleanup failed.');
    } finally {
      setCleaning(null);
    }
  };

  if (loading) return <FullPageLoader label="Running diagnostics…" />;

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">
            Diagnostics
          </h1>
          <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
            System health checks, hardware profile, and storage management.
          </p>
        </div>
        <Button variant="secondary" onClick={runCheck} loading={runningCheck}>
          <RefreshCw className="h-4 w-4" aria-hidden /> Run Check
        </Button>
      </div>

      {/* Overall Status */}
      {health && (
        <Card className="flex items-center gap-3 p-4">
          {health.overall === 'healthy' ? (
            <CheckCircle2 className="h-6 w-6 text-meter-500" />
          ) : health.overall === 'degraded' ? (
            <AlertTriangle className="h-6 w-6 text-signal-500" />
          ) : (
            <XCircle className="h-6 w-6 text-rec-500" />
          )}
          {overallBadge(health.overall)}
          <span className="text-xs text-ink-400">
            Last check: {new Date(health.timestamp).toLocaleTimeString()}
          </span>
        </Card>
      )}

      {/* Hardware Profile */}
      {hardware && (
        <Card className="p-5">
          <h2 className="mb-3 flex items-center gap-2 font-display text-lg font-semibold">
            <Cpu className="h-5 w-5 text-signal-500" /> Your System
          </h2>
          <dl className="grid grid-cols-2 gap-x-8 gap-y-2 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-ink-400">OS</dt>
              <dd className="font-medium">{hardware.os}</dd>
            </div>
            <div>
              <dt className="text-ink-400">CPU</dt>
              <dd className="font-medium">{hardware.cpuModel}</dd>
            </div>
            <div>
              <dt className="text-ink-400">Cores</dt>
              <dd className="font-medium">{hardware.cpuCores}</dd>
            </div>
            <div>
              <dt className="text-ink-400">RAM</dt>
              <dd className="font-medium">{hardware.totalMemoryGB} GB</dd>
            </div>
            <div>
              <dt className="text-ink-400">Architecture</dt>
              <dd className="font-medium">{hardware.arch}</dd>
            </div>
            <div>
              <dt className="text-ink-400">Node.js</dt>
              <dd className="font-medium">{hardware.nodeVersion}</dd>
            </div>
            <div className="sm:col-span-3">
              <dt className="text-ink-400">Recommended Mode</dt>
              <dd className="font-medium text-signal-600">{hardware.recommendedMode}</dd>
            </div>
          </dl>
        </Card>
      )}

      {/* Component Health */}
      {health && (
        <Card className="p-5">
          <h2 className="mb-3 flex items-center gap-2 font-display text-lg font-semibold">
            <Activity className="h-5 w-5 text-signal-500" /> System Components
          </h2>
          <div className="flex flex-col gap-3">
            {health.components.map((comp) => (
              <div key={comp.name} className="flex items-center justify-between gap-4 rounded-lg border border-ink-100 p-3 dark:border-ink-800">
                <div className="flex items-center gap-3">
                  {statusIcon(comp.status)}
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{comp.name}</span>
                      {comp.required && <Badge tone="gray">Required</Badge>}
                    </div>
                    <p className="text-xs text-ink-500 dark:text-paper-400">{comp.detail}</p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-ink-400">{comp.checkDurationMs}ms</span>
                  {statusBadge(comp.status)}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Storage */}
      {storage && (
        <Card className="p-5">
          <h2 className="mb-3 flex items-center gap-2 font-display text-lg font-semibold">
            <HardDrive className="h-5 w-5 text-signal-500" /> Storage
          </h2>
          <p className="mb-3 text-sm text-ink-500 dark:text-paper-400">
            Total: {formatBytes(storage.totalBytes)}
          </p>
          <div className="flex flex-col gap-2">
            {storage.categories
              .filter((c) => c.sizeBytes > 0 || !c.safeToClean)
              .sort((a, b) => b.sizeBytes - a.sizeBytes)
              .map((cat) => (
                <div key={cat.name} className="flex items-center justify-between gap-3 rounded-lg border border-ink-100 p-3 dark:border-ink-800">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm">{cat.name}</span>
                      {!cat.safeToClean && <Badge tone="gray">User Data</Badge>}
                      {cat.safeToClean && <Badge tone="blue">Cache</Badge>}
                    </div>
                    <p className="mt-0.5 text-xs text-ink-500 dark:text-paper-400">{cat.description}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-sm font-bold">{formatBytes(cat.sizeBytes)}</span>
                    {cat.safeToClean && cat.sizeBytes > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleCleanup(cat.name)}
                        loading={cleaning === cat.name}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
          </div>
        </Card>
      )}
    </div>
  );
}
