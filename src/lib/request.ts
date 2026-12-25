import 'server-only';

// Request metadata helpers.

/** Best-effort client IP from proxy headers. */
export function getClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.headers.get('x-real-ip') ?? req.headers.get('cf-connecting-ip') ?? 'unknown';
}

export function getUserAgent(req: Request): string | undefined {
  const ua = req.headers.get('user-agent');
  return ua ? ua.slice(0, 300) : undefined;
}
