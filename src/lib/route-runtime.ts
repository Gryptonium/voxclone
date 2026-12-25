// ---------------------------------------------------------------------------
// M19b — where each API route may run.
//
//  * hosted    — works on the Workers runtime (and on Node).
//  * node-only — needs disk, ffmpeg, local engines or Ollama; every handler
//                calls requireNodeRuntime() first and answers 503
//                NOT_AVAILABLE_HOSTED on the hosted site.
//  * internal  — the generation node's jobs API (bearer token, not users).
//
// Keys are route paths under src/app/api, as in the folder tree. A test walks
// every route.ts and fails when one is missing here, so a new route cannot
// ship without someone deciding where it runs.
// ---------------------------------------------------------------------------

export type RouteRuntime = 'hosted' | 'node-only' | 'internal';

export const ROUTE_RUNTIME: Record<string, RouteRuntime> = {
  '/api/abuse': 'hosted',
  '/api/admin/users': 'hosted',
  '/api/admin/users/[id]': 'hosted',
  '/api/admin/users/[id]/revoke': 'hosted',
  '/api/admin/users/[id]/subscription': 'hosted',
  '/api/auth/csrf': 'hosted',
  '/api/auth/google/callback': 'hosted',
  '/api/auth/google/link/start': 'hosted',
  '/api/auth/google/start': 'hosted',
  '/api/auth/identities': 'hosted',
  '/api/auth/login': 'hosted',
  '/api/auth/logout': 'hosted',
  '/api/auth/me': 'hosted',
  '/api/auth/register': 'hosted',
  '/api/config': 'hosted',
  '/api/delivery/resolve': 'hosted',
  // Deterministic analysis runs anywhere; the Ollama path already degrades.
  '/api/director/analyze': 'hosted',
  '/api/director/benchmark': 'node-only',
  '/api/director/course/projects': 'node-only',
  '/api/director/enhance': 'node-only',
  '/api/director/generate-narration': 'node-only',
  '/api/director/generate-segment': 'node-only',
  '/api/director/master': 'node-only',
  // Reports Ollama as unreachable on the hosted site rather than failing.
  '/api/director/ollama-status': 'hosted',
  '/api/generations': 'hosted',
  '/api/generations/[id]': 'hosted',
  '/api/generations/[id]/audio': 'hosted',
  // Audio edits run ffmpeg.
  '/api/generations/[id]/edit': 'node-only',
  // The generation node's jobs API (bearer token; hosted queue only).
  '/api/internal/jobs/claim': 'internal',
  '/api/internal/jobs/complete': 'internal',
  '/api/internal/jobs/fail': 'internal',
  '/api/internal/jobs/file': 'internal',
  '/api/internal/jobs/heartbeat': 'internal',
  '/api/pronunciations': 'hosted',
  '/api/pronunciations/[id]': 'hosted',
  '/api/provider/engines': 'hosted',
  '/api/provider/health': 'hosted',
  '/api/qa': 'node-only',
  '/api/server/status': 'hosted',
  '/api/settings/account': 'hosted',
  '/api/settings/consent': 'hosted',
  '/api/settings/data': 'hosted',
  '/api/settings/password': 'hosted',
  '/api/storage': 'hosted',
  '/api/subscription': 'hosted',
  '/api/subscription/plans': 'hosted',
  '/api/subscription/usage/history': 'hosted',
  // Disk usage, hardware profile and the storage sweep read the local disk.
  '/api/system': 'node-only',
  '/api/usage': 'hosted',
  '/api/voices': 'hosted',
  '/api/voices/[id]': 'hosted',
  '/api/voices/[id]/consent': 'hosted',
  // Hosted via the job queue (Tasks 6–8).
  '/api/voices/[id]/generate': 'hosted',
  // Hosted via sample_validation jobs (Task 10).
  '/api/voices/[id]/samples': 'hosted',
  '/api/voices/[id]/samples/[sampleId]': 'hosted',
  '/api/voices/[id]/samples/[sampleId]/audio': 'hosted',
  '/api/voices/[id]/status': 'hosted',
  '/api/voices/[id]/styles': 'hosted',
  '/api/voices/[id]/styles/[style]': 'hosted',
  '/api/voices/[id]/styles/[style]/audio': 'hosted',
};
