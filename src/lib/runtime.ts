import 'server-only';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { ApiError } from './errors';
import type { D1ExecLike } from './d1-schema';
import type { R2BucketLike } from './storage';

// ---------------------------------------------------------------------------
// Which runtime is serving this request?
//
//  * Hosted (Cloudflare Workers via OpenNext): an OpenNext context exists and
//    carries the env.DB D1 binding. No filesystem, no child processes, no
//    ffmpeg, no private-network fetches (global_fetch_strictly_public).
//
//  * Node (dev server, tests, `next build`, the packaged exe): everything.
//
// The probe is per request — getCloudflareContext() throws outside an
// OpenNext request context (plain Node, or module evaluation during build),
// which is exactly the "not hosted" answer.
// ---------------------------------------------------------------------------

/** This request's Workers env, or undefined outside an OpenNext context. */
function workersEnv(): Record<string, unknown> | undefined {
  try {
    const ctx = getCloudflareContext() as unknown as { env?: Record<string, unknown> };
    return ctx?.env;
  } catch {
    // No OpenNext context (plain Node).
    return undefined;
  }
}

/** The D1 binding for this request, or undefined outside Workers. */
export function d1Binding(): D1ExecLike | undefined {
  return workersEnv()?.DB as D1ExecLike | undefined;
}

/** The R2 bucket binding (FILES) for this request, or undefined outside Workers. */
export function r2Binding(): R2BucketLike | undefined {
  return workersEnv()?.FILES as R2BucketLike | undefined;
}

/** True when this request is served by the hosted (Workers) runtime. */
export function isHostedRuntime(): boolean {
  return d1Binding() !== undefined;
}

/** The 503 a node-only feature answers with on the hosted site. */
export function notAvailableHosted(feature: string): ApiError {
  return new ApiError(
    503,
    'NOT_AVAILABLE_HOSTED',
    `${feature} is not available on the hosted site — use the desktop app or a self-hosted server.`,
    { feature }
  );
}

/**
 * Guard for features that need the Node runtime (disk, ffmpeg, local engines).
 * Call first in the handler, inside `handle()`, so the error becomes a 503.
 */
export function requireNodeRuntime(feature: string): void {
  if (isHostedRuntime()) throw notAvailableHosted(feature);
}
