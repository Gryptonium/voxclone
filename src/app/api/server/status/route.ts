import { handle, json, requireAuthedRequest } from '@/lib/api';
import { env } from '@/lib/env';
import { getProvider } from '@/lib/providers';
import { prisma } from '@/lib/db';
import { SERVER_STARTED_AT, serverUptimeSeconds, formatUptime } from '@/lib/server-info';
import { ApiError } from '@/lib/errors';
import { generationNodeStatus } from '@/lib/hosted-status';

export const runtime = 'nodejs';

/**
 * Server-status endpoint — aggregates health, uptime, and recent local-engine
 * generations so the dashboard can display a single comprehensive view.
 * Requires authentication but is not admin-only (the data mirrors what the
 * existing /api/provider/health exposes, plus the caller's own generations).
 */
export async function GET(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);

    // Provider health (same probe as /api/provider/health)
    let provider = null;
    let healthOk = false;
    let healthDetail = '';
    let providerId = '';
    let providerDisplayName = 'Unconfigured provider';
    // Hosted (M19b): the engines run on a generation node the Worker cannot
    // reach, so the node's last check-in stands in for the provider probe.
    const nodes = await generationNodeStatus();
    try {
      provider = getProvider();
      providerId = provider.id;
      providerDisplayName = provider.displayName;
      if (nodes) {
        const online = nodes.nodes.filter((n) => n.online);
        healthOk = nodes.online;
        healthDetail = nodes.online
          ? `Generation node ${online.map((n) => n.nodeId).join(', ')} online.`
          : 'No generation node is online. Generations wait in the queue until one connects.';
      } else if (provider.health) {
        const h = await provider.health();
        healthOk = h.ok;
        healthDetail = h.detail ?? '';
      } else {
        healthOk = true;
        healthDetail = 'This provider has no live health check.';
      }
    } catch (err) {
      if (err instanceof ApiError) providerDisplayName = err.message;
      healthOk = false;
      healthDetail = 'Provider configuration error.';
    }

    const isLocal = providerId === 'selfhosted' || providerId === 'pocket';

    // Recent generations for this user (limited to the local provider)
    const recentGenerations = await prisma.speechGeneration.findMany({
      where: {
        userId: dbUser.id,
        deletedAt: null,
        providerName: providerId,
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        text: true,
        status: true,
        outputFormat: true,
        durationSeconds: true,
        sizeBytes: true,
        providerName: true,
        createdAt: true,
        error: true,
      },
    });

    // Aggregate stats for this user
    const totalGenerated = await prisma.speechGeneration.count({
      where: { userId: dbUser.id, deletedAt: null },
    });
    const totalLocal = await prisma.speechGeneration.count({
      where: { userId: dbUser.id, deletedAt: null, providerName: providerId },
    });
    const failedLocal = await prisma.speechGeneration.count({
      where: { userId: dbUser.id, deletedAt: null, providerName: providerId, status: 'failed' },
    });

    const uptimeSeconds = serverUptimeSeconds();

    return json({
      provider: {
        id: providerId,
        displayName: providerDisplayName,
        local: isLocal,
        ok: healthOk,
        detail: healthDetail,
      },
      server: {
        startedAt: new Date(SERVER_STARTED_AT).toISOString(),
        uptimeSeconds,
        uptime: formatUptime(uptimeSeconds),
        nodeVersion: process.version,
      },
      config: {
        voiceProvider: env.VOICE_PROVIDER,
        selfhostedBaseUrl: env.SELFHOSTED_BASE_URL,
      },
      // Null off the hosted site.
      generationNodes: nodes,
      generations: {
        total: totalGenerated,
        totalLocal,
        failedLocal,
        recent: recentGenerations,
      },
    });
  });
}