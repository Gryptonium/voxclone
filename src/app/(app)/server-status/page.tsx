'use client';

import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileAudio,
  Power,
  RefreshCw,
  Server,
  Terminal,
} from 'lucide-react';
import { api, ApiClientError } from '@/lib/client';
import { Badge, Button, Card, EmptyState, FullPageLoader, statusTone } from '@/components/ui';

interface ServerStatusData {
  provider: {
    id: string;
    displayName: string;
    local: boolean;
    ok: boolean;
    detail: string;
  };
  server: {
    startedAt: string;
    uptimeSeconds: number;
    uptime: string;
    nodeVersion: string;
  };
  config: {
    voiceProvider: string;
    selfhostedBaseUrl: string;
  };
  /** Hosted site only (null otherwise): its generation nodes and job queue. */
  generationNodes: {
    nodes: Array<{ nodeId: string; lastSeenAt: number; online: boolean; engines: string[]; version: string }>;
    online: boolean;
    queued: number;
    running: number;
  } | null;
  generations: {
    total: number;
    totalLocal: number;
    failedLocal: number;
    recent: Array<{
      id: string;
      text: string;
      status: string;
      outputFormat: string;
      durationSeconds: number;
      sizeBytes: number;
      providerName: string;
      createdAt: string;
      error: string | null;
    }>;
  };
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function formatDuration(seconds: number): string {
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${s.toFixed(0)}s`;
}

const RESTART_INSTRUCTIONS: Record<string, { title: string; steps: string[] }> = {
  pocket: {
    title: 'Pocket TTS voice engine',
    steps: [
      'The Pocket TTS server runs as a separate Python process, not inside this application.',
      'In this installation it is started automatically alongside the app (port 8010).',
      'For development: python selfhosted/pocket/server.py --port 8010 (from the repo root).',
      'The server listens on http://127.0.0.1:8010 by default (matching POCKET_BASE_URL).',
      'After starting, check the health endpoint: curl http://127.0.0.1:8010/health',
    ],
  },
  default: {
    title: 'Voice engine',
    steps: [
      'The voice engine runs as a separate service outside this application.',
      'Check your provider documentation for startup instructions.',
      'Ensure the POCKET_BASE_URL in your .env.local points to the correct address.',
    ],
  },
};

export default function ServerStatusPage() {
  const [data, setData] = useState<ServerStatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api<ServerStatusData>('/api/server/status');
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not load server status.');
    } finally {
      setLoading(false);
    }
  };

  // Poll silently while disconnected so the page recovers without a manual refresh
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(true), 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  };

  if (loading && !data) return <FullPageLoader label="Loading server status…" />;
  if (error && !data) return <EmptyState icon={<AlertCircle className="h-10 w-10" />} title="Could not load server status" description={error} />;
  if (!data) return null;

  const { provider, server, config, generations, generationNodes } = data;
  const isPocket = provider.id === 'pocket';
  const instructions = isPocket ? RESTART_INSTRUCTIONS.pocket : RESTART_INSTRUCTIONS.default;

  return (
    <div className="flex flex-col gap-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Server status</h1>
            <Badge tone={provider.ok ? 'green' : 'red'}>
              {provider.ok ? 'Connected' : 'Disconnected'}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
            {provider.displayName} · {config.voiceProvider}
          </p>
        </div>
        <Button variant="secondary" onClick={handleRefresh} loading={refreshing}>
          <RefreshCw className="h-4 w-4" aria-hidden />
          Refresh
        </Button>
      </div>

      {/* Stat cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* Provider health */}
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <span className={`flex h-10 w-10 items-center justify-center rounded-xl border ${
              provider.ok
                ? 'border-meter-500/30 bg-meter-500/10 text-meter-500'
                : 'border-rec-500/30 bg-rec-500/10 text-rec-500'
            }`}>
              {provider.ok ? <CheckCircle2 className="h-5 w-5" aria-hidden /> : <AlertCircle className="h-5 w-5" aria-hidden />}
            </span>
            <div className="min-w-0">
              <p className="font-display text-lg font-bold">{provider.ok ? 'Reachable' : 'Unreachable'}</p>
              <p className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">
                {provider.detail}
              </p>
            </div>
          </div>
          {!provider.ok && provider.local && (
            <p className="mt-3 text-xs text-rec-600 dark:text-rec-400">
              Make sure the voice server is running. See the restart instructions below.
            </p>
          )}
        </Card>

        {/* Uptime */}
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-ink-200 bg-ink-950 text-signal-400 dark:border-ink-700">
              <Clock className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <p className="font-display text-lg font-bold">{server.uptime}</p>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">App server uptime</p>
            </div>
          </div>
          <p className="mt-2 font-mono text-[10px] text-ink-400 dark:text-paper-500">
            Started {formatDate(server.startedAt)} · Node {server.nodeVersion}
          </p>
        </Card>

        {/* Server URL */}
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-ink-200 bg-ink-950 text-signal-400 dark:border-ink-700">
              <Server className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="truncate font-display text-lg font-bold">{config.selfhostedBaseUrl}</p>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Voice server URL</p>
            </div>
          </div>
        </Card>

        {/* Generations */}
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-ink-200 bg-ink-950 text-signal-400 dark:border-ink-700">
              <FileAudio className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <p className="font-display text-lg font-bold">
                {generations.totalLocal}
                {generations.failedLocal > 0 && (
                  <span className="ml-1.5 text-sm font-normal text-rec-500">
                    ({generations.failedLocal} failed)
                  </span>
                )}
              </p>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">
                Local generations ({generations.total} total)
              </p>
            </div>
          </div>
        </Card>
      </div>

      {/* Hosted site: the generation servers doing the synthesis */}
      {generationNodes && (
        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">
              Generation servers
            </h2>
            <p className="font-mono text-xs text-ink-500 dark:text-paper-400">
              {generationNodes.queued} waiting · {generationNodes.running} running
            </p>
          </div>
          {generationNodes.nodes.length === 0 ? (
            <EmptyState
              icon={<Server className="h-10 w-10" aria-hidden />}
              title="No generation server has connected yet"
              description="Generations wait in the queue until a generation server connects. Unstarted jobs are cancelled and refunded after 15 minutes."
            />
          ) : (
            <Card className="divide-y">
              {generationNodes.nodes.map((n) => (
                <div key={n.nodeId} className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-sm font-medium">
                      <span className="truncate">{n.nodeId}</span>
                      <Badge tone={n.online ? 'green' : 'red'}>{n.online ? 'Online' : 'Offline'}</Badge>
                    </p>
                    <p className="font-mono text-[11px] text-ink-500 dark:text-paper-400">
                      {n.engines.length > 0 ? n.engines.join(', ') : 'no engines reported'}
                      {n.version && ` · v${n.version}`}
                    </p>
                  </div>
                  <p className="font-mono text-[11px] text-ink-500 dark:text-paper-400">
                    Last seen {formatDate(new Date(n.lastSeenAt).toISOString())}
                  </p>
                </div>
              ))}
            </Card>
          )}
        </section>
      )}

      {/* Recent generations */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">Recent local generations</h2>
        </div>
        {generations.recent.length === 0 ? (
          <EmptyState
            icon={<FileAudio className="h-10 w-10" aria-hidden />}
            title="No local generations yet"
            description="Generations using the local voice provider will appear here once completed."
          />
        ) : (
          <Card className="divide-y">
            {generations.recent.map((g) => (
              <div key={g.id} className="flex items-center justify-between gap-4 p-4">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {g.text.length > 100 ? `${g.text.slice(0, 100)}…` : g.text}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-xs text-ink-500 dark:text-paper-400">
                    <Badge tone={statusTone(g.status)}>{g.status}</Badge>
                    <span>{formatDate(g.createdAt)}</span>
                    {g.status === 'complete' && (
                      <span>
                        {formatDuration(g.durationSeconds)} · {g.outputFormat.toUpperCase()} · {formatBytes(g.sizeBytes)}
                      </span>
                    )}
                    {g.status === 'failed' && g.error && (
                      <span className="text-rec-500">{g.error.slice(0, 120)}</span>
                    )}
                  </p>
                </div>
              </div>
            ))}
          </Card>
        )}
      </section>

      {/* Server info */}
      <section>
        <h2 className="mb-3 font-display text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">System info</h2>
        <Card className="p-5">
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Voice provider</dt>
              <dd className="font-medium text-ink-900 dark:text-paper-50">{provider.displayName}</dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Provider ID</dt>
              <dd className="font-mono text-sm text-ink-900 dark:text-paper-50">{provider.id}</dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Server URL</dt>
              <dd className="font-mono text-sm text-ink-900 dark:text-paper-50">{config.selfhostedBaseUrl}</dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Node version</dt>
              <dd className="font-medium text-ink-900 dark:text-paper-50">{server.nodeVersion}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Server started</dt>
              <dd className="font-medium text-ink-900 dark:text-paper-50">
                {new Date(server.startedAt).toLocaleString()} ({server.uptime} ago)
              </dd>
            </div>
          </dl>
        </Card>
      </section>

      {/* Restart instructions */}
      <section>
        <div className="mb-3 flex items-center gap-2">
          <Power className="h-5 w-5 text-ink-500 dark:text-paper-400" aria-hidden />
          <h2 className="font-display text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">
            Restart instructions
          </h2>
        </div>
        <Card className="p-5">
          <h3 className="mb-2 font-medium text-ink-900 dark:text-paper-50">{instructions.title}</h3>
          <ol className="ml-5 list-decimal space-y-1.5 text-sm text-ink-700 dark:text-paper-200">
            {instructions.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
          {isPocket && (
            <div className="mt-4 rounded-lg border border-ink-200 bg-ink-50 p-4 font-mono text-xs dark:border-ink-700 dark:bg-ink-900">
              <div className="mb-1 flex items-center gap-1.5 text-ink-500 dark:text-paper-400">
                <Terminal className="h-3.5 w-3.5" aria-hidden />
                Quick start
              </div>
              <code className="block whitespace-pre text-ink-800 dark:text-paper-100">
                {`python selfhosted/pocket/server.py --port 8010`}
              </code>
              <code className="mt-1 block whitespace-pre text-ink-500 dark:text-paper-400">
                {`# Health check:\n# curl http://127.0.0.1:8010/health\n# The packaged app starts the Pocket TTS engine automatically.`}
              </code>
            </div>
          )}
        </Card>
      </section>
    </div>
  );
}