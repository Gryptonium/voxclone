import 'server-only';

/**
 * Timestamp the Node process started — used by the server-status dashboard
 * to report how long the application server has been running.
 */
export const SERVER_STARTED_AT = Date.now();

export function serverUptimeSeconds(): number {
  return Math.floor((Date.now() - SERVER_STARTED_AT) / 1000);
}

export function formatUptime(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}