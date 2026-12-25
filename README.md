# VoxClone Studio

A **consent-based AI voice-cloning web application**. Users can only clone a voice they own or have explicit authorization to use. Every generation is clearly labeled as AI-created.

- **Stack:** Next.js 14 (App Router) · TypeScript · Tailwind CSS · PostgreSQL (SQLite for local dev/tests) · Prisma · Zod · jose (JWT sessions) · bcrypt · FFmpeg (server-side audio validation & normalization) · pluggable `VoiceProvider` adapters
- **No anonymous cloning:** registration required, consent declaration required per voice profile, public-figure names blocked, full audit logging.

---

## Safety model (summary)

1. Authentication required before uploads or generation.
2. Explicit consent declaration stored per voice profile (timestamp, user, profile, authorization type, declaration).
3. Profile/speaker names are screened against a configurable list of public figures and deceptive phrases.
4. User- and IP-level rate limiting everywhere (in-memory or Redis).
5. Upload formats restricted to WAV / MP3 / M4A / WebM with size, duration, count, magic-byte and decode validation.
6. Generated files embed AI metadata (`x-ai-generated`, RIFF INFO / ID3 tags), are served with an `X-AI-Generated` header, and can include an audible disclosure tone.
7. Private audio is served through HMAC-signed, expiring, owner-only URLs with HTTP Range support.
8. Audit events for profile creation, sample upload, generation, download, consent, deletion, login/logout.
9. Deleting a profile removes provider-side voice data, stored files, and related generations.

See [`docs/SECURITY.md`](docs/SECURITY.md) and [`docs/RESPONSIBLE_USE.md`](docs/RESPONSIBLE_USE.md).

---

## Quick start (local development — no Postgres required)

Requires **Node.js ≥ 18.17** and npm.

```bash
cd voxclone-studio
npm install

# SQLite local dev database (fastest path — no Postgres server needed)
npm run db:sqlite:schema     # regenerate prisma/schema.sqlite.prisma (already committed)
npm run prisma:generate:sqlite
npm run db:push:sqlite       # creates prisma/dev.db

# Seed a demo account + consented voice profile
npm run db:seed

# Run the app
npm run dev                  # http://localhost:3000
```

Demo login: **demo@voxclone.dev / demo-password-123**

### Administrator accounts (no usage limits)

Administrators are exempt from the hourly/daily/monthly generation limits and the
storage quota — so running the project yourself costs nothing extra. Create or
promote an account to `admin`:

```bash
npm run create-admin -- admin@example.com 'a-strong-password-123' 'Admin Name'
# or: ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create-admin
```

Existing accounts with that email are promoted in place; the command also resets
the password. The dashboard shows an **Administrator** badge and "unlimited"
usage for these accounts. Administrators still pass through consent, upload
validation, and AI-disclosure safeguards — only usage caps are lifted.

Administrators also get an **Admin** page (`/admin`, linked in the app nav)
where they can list every user with their role and current usage, promote or
demote administrators, and **revoke** abusive accounts (blocks sign-in and
permanently deletes that user's voice data). Admins cannot demote or revoke
their own account.

> First create your local env file (`.env.local` is gitignored — never commit it):
>
> ```bash
> cp .env.example .env.local
> # then set JWT_SECRET (≥32 chars) and DATABASE_URL=file:./dev.db for SQLite
> ```
>
> The defaults (`VOICE_PROVIDER=mock`, `STORAGE_DRIVER=local`) work out of the box.

### Postgres + Docker (production-like)

```bash
docker compose up -d db      # starts PostgreSQL 16 on :5432
cp .env.example .env         # then edit DATABASE_URL / JWT_SECRET
npm run db:migrate           # prisma migrate dev
npm run db:seed
npm run dev
```

---

## Tests

```bash
npm test                     # prepares prisma/test.db, then runs Vitest (unit + API integration, incl. end-to-end happy path)
npm run typecheck            # tsc --noEmit
npm run lint                 # next lint
npm run build                # production build (Prisma client must match your DATABASE_URL provider)
```

Browser end-to-end (optional, needs a browser download):

```bash
npx playwright install chromium
npm run test:e2e
```

Covered: authentication, CSRF, rate limiting, consent enforcement, upload validation (unsupported formats, impostor files, oversized files), voice-profile CRUD, generation (success + provider failure), cross-user authorization (IDOR), signed audio retrieval, profile deletion cleanup, usage tracking, abuse reports, and the full API happy path.

---

## Environment variables

All variables are validated with Zod at startup (`src/lib/env.ts`) — a misconfigured server refuses to boot. Copy `.env.example` and set:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | ✅ | PostgreSQL (`postgresql://…`) or SQLite (`file:./dev.db`) |
| `JWT_SECRET` | ✅ | ≥ 32 chars; session signing (also used for signed audio URLs) |
| `APP_URL` | – | Canonical app URL (origin checks) |
| `SESSION_TTL_DAYS` | – | Session lifetime (default 7) |
| `VOICE_PROVIDER` | – | `mock` · `elevenlabs` · `selfhosted` · `pocket` (default `mock`; Pocket TTS is the sole voice engine) |
| `ELEVENLABS_API_KEY` / `ELEVENLABS_MODEL_ID` | – | Hosted adapter credentials |
| `STORAGE_DRIVER` | – | `local` or `s3` (AWS S3 / R2 / MinIO) |
| `STORAGE_LOCAL_DIR` | – | Local storage root (default `./storage`) |
| `S3_*` | – | Endpoint, region, bucket, keys, path-style |
| `REDIS_URL` | – | Shared rate-limit store across instances |
| `VOCLONE_MIN/MAX_SAMPLE_SECONDS`, `VOCLONE_MAX_SAMPLES_PER_PROFILE`, `VOCLONE_MAX_SAMPLE_BYTES` | – | Upload limits (defaults: 5 s / 10 min / 8 / 25 MB) |
| `VOCLONE_MAX_TEXT_LENGTH`, `VOCLONE_MIN_TEXT_LENGTH` | – | Generation text limits (defaults 2000 / 10) |
| `VOCLONE_GENERATIONS_PER_HOUR/DAY`, `VOCLONE_MONTHLY_GENERATION_LIMIT` | – | Generation frequency + monthly quota |
| `VOCLONE_STORAGE_QUOTA_BYTES` | – | Per-user storage quota |
| `VOCLONE_REQUIRE_AUDIBLE_DISCLOSURE` | – | Force the audible AI disclosure on every generation |
| `VOCLONE_BLOCKED_NAMES` | – | Extra comma-separated impersonation targets |
| `VOCLONE_ALLOW_ANONYMOUS_ABUSE_REPORTS` | – | Allow anonymous abuse reports (default true) |
| `VOCLONE_FFMPEG_PATH` / `VOCLONE_FFPROBE_PATH` | – | Override bundled FFmpeg/FFprobe binaries |

**Secrets never reach the browser.** All provider keys are read server-side only.

---

## Project structure

```
prisma/            schema (PostgreSQL + generated SQLite variant), seed
src/lib/           env validation, auth/CSRF, rate limiting, storage, audio pipeline,
                   safety screening, audit, usage, providers (VoiceProvider interface)
src/app/api/       route handlers (auth, voices, samples, consent, generation, storage, …)
src/app/(app)/     dashboard, voices, studio, history, settings
src/app/(auth)/    login, register
src/components/    accessible UI primitives, recorder, audio player, shell
tests/             Vitest unit + integration suites, Playwright e2e
docs/              PROVIDERS, DEPLOYMENT, SECURITY, RESPONSIBLE_USE
```

## Voice providers

See [`docs/PROVIDERS.md`](docs/PROVIDERS.md). The application ships with:

- **Mock provider** (default) — for trying the app locally. It produces synthetic placeholder audio, not cloned speech. Studio previews still need a Pocket TTS server.
- **ElevenLabs adapter** — code for hosted sample upload, status, TTS and deletion (requires `ELEVENLABS_API_KEY`). The Studio page currently generates through Pocket TTS, not this adapter.
- **Pocket TTS adapter** — the sole voice engine: fast CPU-local zero-shot voice cloning for previews and finals (see `docs/PROVIDERS.md`).
- **Self-hosted template** — structure for Coqui XTTS / Piper / a local TTS wrapper.

## Deployment & CI

See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — includes the production **Dockerfile** (Node 20 + FFmpeg, Next.js standalone) and the GitHub Actions **CI** workflow (`.github/workflows/ci.yml`) that runs lint, typecheck, Prisma validation, unit/integration tests, the production build, a Docker image build, and the Playwright e2e suite on every push.

## Known limitations

- Early-stage project maintained by one developer. The default `mock` provider does not clone voices; real cloning needs a configured provider.
- Safety controls reduce misuse but cannot prove that a consent declaration is truthful.
- Provider models carry their own licenses. XTTS-v2, for example, restricts commercial use.

## Contributing

Issues and pull requests are welcome. Please run `npm run lint`, `npm run typecheck` and `npm test` first, and never attach real people's voice recordings to an issue.

## License

[MIT](LICENSE). Dependencies and voice models keep their own licenses.

This project is a demonstration of responsible voice-cloning infrastructure. It is not affiliated with ElevenLabs, Coqui, or any voice provider.
