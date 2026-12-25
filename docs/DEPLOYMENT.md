# Deployment guide

## Prerequisites

- Node.js ≥ 18.17
- PostgreSQL 14+ (or a managed instance)
- FFmpeg (for full audio validation + normalization + MP3 output). `ffmpeg-static` / `@ffprobe-installer/ffprobe` binaries are used automatically when bundled binaries are present; set `VOCLONE_FFMPEG_PATH` / `VOCLONE_FFPROBE_PATH` to system paths if needed.
- Object storage (optional): AWS S3, Cloudflare R2, MinIO, or any S3-compatible service.
- Redis (recommended for multi-instance rate limiting).

## 1. Database

```bash
cp .env.example .env          # set DATABASE_URL, JWT_SECRET, APP_URL, etc.
npm install
npm run db:migrate            # prisma migrate dev (creates prisma/migrations for PostgreSQL)
npm run db:seed               # optional demo data
```

For a fresh production migration set: `prisma migrate deploy` (after committing the generated `prisma/migrations` folder from a dev environment).

## 2. Build & start

```bash
npm run build                 # Prisma client is generated for the postgresql schema
npm run start                 # serves on PORT (default 3000)
```

Set `NODE_ENV=production`. The CSP header is only emitted in production builds.

## 3. Environment for production

| Group | Variables |
| --- | --- |
| Core | `DATABASE_URL`, `JWT_SECRET` (≥32 chars, `openssl rand -hex 32`), `APP_URL`, `NODE_ENV=production` |
| Provider | `VOICE_PROVIDER`, `ELEVENLABS_API_KEY` (if elevenlabs) |
| Storage | `STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` |
| Rate limiting | `REDIS_URL` |
| Limits/safety | all `VOCLONE_*` variables (see README) |

## 4. Reverse proxy (nginx example)

```nginx
server {
  listen 443 ssl http2;
  server_name voxclone.example.com;
  client_max_body_size 30m;          # allow up to VOCLONE_MAX_SAMPLE_BYTES uploads
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

`X-Forwarded-For` is used for rate limiting; configure it carefully (only trust your proxy).

## 5. Docker (production image)

The repository ships a production `Dockerfile` (Node 20 + FFmpeg) that builds the Next.js **standalone** server:

```bash
docker build -t voxclone-studio .
```

Run it against the compose Postgres — start the DB, apply migrations, then start the app:

```bash
docker compose up -d db
# apply the schema (one-off, from a checkout):
npx prisma migrate deploy        # or: npm run db:push

docker run -d --name voxclone -p 3000:3000 \
  -e DATABASE_URL=postgresql://voxclone:voxclone@localhost:5432/voxclone?schema=public \
  -e JWT_SECRET="$(openssl rand -hex 32)" \
  -e APP_URL=http://localhost:3000 \
  -e STORAGE_DRIVER=local \
  -e STORAGE_LOCAL_DIR=/app/storage \
  -v voxclone_storage:/app/storage \
  voxclone-studio
```

Notes:

- The image includes **FFmpeg/FFprobe** and points `VOCLONE_FFMPEG_PATH` / `VOCLONE_FFPROBE_PATH` at them, so MP3 output, full decode validation, and the audible disclosure mix work out of the box.
- The app runs as a **non-root user**. Use a named volume for `/app/storage` (it inherits the right ownership); a host bind mount may need `chown`.
- Migrations run **outside** the container (`prisma migrate deploy` from CI or a one-off job), then the app starts.
- Runtime env always overrides build-time placeholders — never pass real secrets via `--build-arg`.
- Healthcheck hits `GET /api/config` every 30 s; `PORT`/`HOSTNAME` default to `3000`/`0.0.0.0`.
- For multi-instance production, set `STORAGE_DRIVER=s3` + `S3_*` and `REDIS_URL` (Redis-backed rate limiting).
- No `package-lock.json` is committed yet, so the image uses `npm install`; commit a lockfile and switch to `npm ci` for pinned, reproducible builds.

## 6. CI

GitHub Actions (`.github/workflows/ci.yml`) runs on every push/PR:

1. **quality** — `prisma generate` → `db:validate` (both schemas) → `lint` → `typecheck`
2. **test** — Vitest unit + API integration suite (SQLite, `db:test:prepare`)
3. **build** — production `next build`
4. **docker** — `docker build` of the production image (validates the Dockerfile)
5. **e2e** — Playwright browser happy path against a SQLite-backed dev server

## 7. Hosting options

- **Node VM / VPS**: build and `npm run start` as above; systemd unit provided conceptually:

```ini
[Unit]
Description=VoxClone Studio
After=network.target

[Service]
WorkingDirectory=/srv/voxclone
ExecStart=/usr/bin/npm run start
Restart=always
EnvironmentFile=/srv/voxclone/.env
User=voxclone
```

- **Docker**: `docker compose up -d db` gives Postgres; the production image (section 5) is the recommended containerized path.
- **Vercel**: works for the frontend + serverless routes, but note that **long-running generation and FFmpeg normalization are better suited to Node servers or background jobs**; the storage driver must be S3 (serverless filesystems are ephemeral).

## 8. Operational notes

- Backup Postgres and object storage; restore together (audio keys are referenced by the DB).
- Rotate `JWT_SECRET` only with a session-migration plan (it also signs audio URLs).
- Monitor audit events and abuse reports; set `VOCLONE_ALLOW_ANONYMOUS_ABUSE_REPORTS=false` for stricter deployments.
- Keep FFmpeg up to date; the app degrades gracefully to WAV-only validation if FFprobe is unavailable, but MP3 output and full decode checks require it.

## 9. Hosted site + generation node (M19b)

The Cloudflare-hosted site (Workers, D1, R2) cannot run voice engines or FFmpeg. It queues each generation as a job in D1; a **generation node** — this same app on a machine with the engines, e.g. your desktop or a GPU box — claims jobs, synthesizes, and reports back. Files pass through the site's internal API under the job's lease, so the node needs no storage credentials. The node only makes **outbound HTTPS** requests to the hosted site: no open port, no Cloudflare Tunnel, works behind a home router.

**1. Shared token.** Generate one secret and set it on both sides:

```bash
openssl rand -hex 32
```

- Hosted site: `GENERATION_NODE_TOKEN` in the Sites environment settings (a secret, never in `wrangler.jsonc`).
- Node: `GENERATION_NODE_TOKEN` in its environment.

The token unlocks only `/api/internal/jobs/*`; it is never a user session. With it unset, those routes refuse everything.

**2. Start the node.**

```bash
VOCLONE_NODE_ROLE=worker
VOCLONE_HOSTED_URL=https://<your hosted site>
# optional, shown in the site's status; defaults to the hostname
VOCLONE_NODE_ID=studio-pc
```

then `npm run start` (or the `generation-node` service in `docker-compose.yml`). The node never opens a database, but the app's config check still needs `DATABASE_URL` and `JWT_SECRET` set to any valid values. It logs `node: generation node starting` with the engines it found, runs one job at a time, renews its lease every 30 s, and backs off to one poll every 30 s while idle. On `SIGTERM` it finishes and reports the current job first. It claims nothing while its engine fails a health check, so a down or busy engine leaves jobs queued instead of failing them; the site then shows the node as offline after 90 s.

**Failure behavior.** A job whose node goes silent is retried when its 90 s lease expires (3 attempts). A job no node finishes within 15 minutes — including when no node is online — fails and its reserved credits are released, so users are never charged for audio they did not get.

**Rotating the token.** Set the new value on the hosted site, then on the node, and restart the node. Jobs claimed with the old token in between simply expire and are retried.

**Keeping the site private.** Set `VOCLONE_SITE_PASSWORD` on the hosted site and every page and API asks for it through the browser's password prompt (any username). The generation node is unaffected. Clear the setting to open the site.
