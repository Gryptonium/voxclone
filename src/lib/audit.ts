import 'server-only';
import { prisma } from './db';
import { log } from './errors';
import { getClientIp, getUserAgent } from './request';

// The SQLite schema stores audit metadata as a JSON string (SQLite has no
// native Json column); Postgres uses the native Json type.
const isSqlite = (process.env.DATABASE_URL ?? '').startsWith('file:');

export interface AuditInput {
  userId?: string;
  action: string;
  resourceType?: string;
  resourceId?: string;
  req?: Request;
  metadata?: Record<string, unknown>;
}

/**
 * Append an immutable audit event. Audit logging must never fail a request,
 * so failures are logged and swallowed.
 */
export async function audit(input: AuditInput): Promise<void> {
  try {
    await prisma.auditEvent.create({
      data: {
        userId: input.userId ?? null,
        action: input.action,
        resourceType: input.resourceType ?? null,
        resourceId: input.resourceId ?? null,
        ipAddress: input.req ? getClientIp(input.req) : null,
        userAgent: input.req ? getUserAgent(input.req) : null,
        metadata: (isSqlite
          ? (input.metadata != null ? JSON.stringify(input.metadata) : null)
          : input.metadata) as never,
      },
    });
  } catch (err) {
    log('error', 'audit write failed', { message: err instanceof Error ? err.message : String(err) });
  }
}
