# Security & responsible-use design

This document explains how VoxClone Studio meets each security requirement and how to operate it safely in production.

## Authentication & sessions

- Passwords hashed with **bcrypt (cost 12)** — never stored or logged in plain text.
- Sessions are **signed JWTs** (HS256, `JWT_SECRET` ≥ 32 chars) in a **httpOnly, SameSite=Lax** cookie, 7 days by default, with `secure` flag in production.
- Every protected endpoint re-verifies the session **server-side** (`requireUser`); middleware is UX-level only and never the security boundary.
- Registration and login are rate limited per IP (and per IP+email for login). Generic error messages avoid user enumeration on login.

## CSRF

- Double-submit token: a non-httpOnly `vc_csrf` cookie must match the `X-CSRF-Token` header on every state-changing request (`assertCsrf`).
- SameSite=Lax cookies plus an Origin/Host check as defense in depth.
- The API client refreshes the token automatically (`src/lib/client.ts`).

## Authorization & IDOR prevention

- Every query is scoped by `userId`; cross-user access returns **404** (never reveals existence).
- Storage keys are namespaced per user: `users/{userId}/voices/…` and `users/{userId}/generations/…`.
- Private audio is delivered through **HMAC-signed, expiring URLs** (`/api/storage`): the signature binds key + user + expiry, the session user must match the signed user, and the key must live in that user’s namespace. S3 mode redirects to fresh presigned URLs; local mode streams with HTTP Range support.

## File handling

- Allowed formats: WAV, MP3, M4A, WebM — enforced by extension **and** MIME.
- **Magic-byte sniffing** and server-side decode (FFprobe, with a built-in WAV parser fallback) — MIME headers alone are never trusted.
- Limits: file size, duration (min/max), samples per profile, per-user storage quota — all configurable via `VOCLONE_*` env vars.
- Files are stored under **randomized UUID keys**; original filenames are sanitized.
- FFmpeg normalizes accepted samples to 44.1 kHz mono PCM WAV when available.
- Local storage paths reject any key outside the safe regex (path-traversal protection).

## Abuse prevention

- Consent declaration required per profile (stored with timestamp, user, IP, UA, authorization type, declaration).
- Impersonation screening on profile/speaker names against a configurable blocklist + deceptive phrases (`src/lib/safety.ts`).
- No anonymous cloning: every upload and generation requires an authenticated user.
- Rate limits on registration, login, profile creation, uploads, generation (hourly/daily/monthly), downloads, and abuse reports — in-memory by default, Redis-backed when `REDIS_URL` is set.
- **Audit trail** (`AuditEvent`) for register/login/logout, profile create/status/delete, sample upload/delete, consent, generation create/failed, generation delete, account changes.
- Abuse reports (`/api/abuse`) with optional anonymity, rate limited per IP.
- Deleting a profile removes provider-side voice data, stored sample/generation files, and related rows; account deletion removes everything.

## AI disclosure

- Persistent UI banner across every page.
- Generated files embed metadata (`x-ai-generated`, RIFF INFO `ISFT`/`ICMT`, ID3 comments) and are served with an `X-AI-Generated` header.
- Optional (or forced via `VOCLONE_REQUIRE_AUDIBLE_DISCLOSURE`) audible tone sequence at the start of generated audio.
- No features exist to evade voice authentication, fraud checks, moderation, watermarking, or detection systems.

## Web headers & transport

- CSP (production), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `frame-ancestors 'none'` — see `next.config.mjs`.
- Request-size limits enforced at the application level (multipart uploads are validated after parse; set a reverse-proxy `client_max_body_size` too).

## Environment & operational hardening

- All env vars validated with Zod **at startup**; misconfiguration refuses to boot.
- Secrets (JWT, provider keys, S3 keys) live only in env vars; logs are structured and redacted (no bodies, no tokens).
- Run behind HTTPS; set `VOCLONE_ALLOW_ANONYMOUS_ABUSE_REPORTS=false` to require sign-in for reports if desired.
- Multi-instance deployments: set `REDIS_URL` for shared rate limiting, S3 for shared storage, and a shared `JWT_SECRET`.

## Known considerations

- Rate limiting is best-effort (in-memory resets on restart; Redis recommended for scale).
- The impersonation blocklist is a heuristic, not a guarantee — pair it with human review of abuse reports and provider-side moderation.
- The self-hosted provider is a template; validate your model’s safety posture before enabling it publicly.
