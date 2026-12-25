# syntax=docker/dockerfile:1
#
# VoxClone Studio — production image
# Node 20 + FFmpeg, Next.js standalone server.
#
# Build:      docker build -t voxclone-studio .
# Run:        docker run -p 3000:3000 \
#               -e DATABASE_URL=postgresql://user:pass@host:5432/voxclone \
#               -e JWT_SECRET="$(openssl rand -hex 32)" \
#               -e APP_URL=https://voxclone.example.com \
#               -v voxclone_storage:/app/storage \
#               voxclone-studio
#
# Migrations run outside the container (CI job or one-off) with
# `npx prisma migrate deploy`. Runtime env vars always override the
# build-time placeholders below — never bake real secrets into images.

# ------------------------------------------------------------- dependencies
FROM node:20-bookworm-slim AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# No package-lock.json is committed yet, so installs are non-pinned.
# Once a lockfile lands, switch to `npm ci` for reproducible builds.
COPY package.json ./
RUN npm install --no-audit --no-fund

# ------------------------------------------------------------------- build
FROM node:20-bookworm-slim AS builder
WORKDIR /app
# Placeholders only: env.ts validates at module load and Next builds need
# these present, but no database connection is made at build time.
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    NEXT_OUTPUT=standalone \
    DATABASE_URL=postgresql://voxclone:voxclone@localhost:5432/voxclone?schema=public \
    JWT_SECRET=voxclone-docker-build-placeholder-secret-change-me-0123456789 \
    APP_URL=http://localhost:3000 \
    VOICE_PROVIDER=pocket \
    STORAGE_DRIVER=local
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run prisma:generate \
    && npm run build

# ------------------------------------------------------------------- runner
FROM node:20-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    STORAGE_LOCAL_DIR=/app/storage \
    VOCLONE_FFMPEG_PATH=/usr/bin/ffmpeg \
    VOCLONE_FFPROBE_PATH=/usr/bin/ffprobe
# FFmpeg + FFprobe: server-side audio validation, normalization, MP3 output
# and the audible AI-disclosure mix. ca-certificates for outbound HTTPS
# (ElevenLabs / S3 clients).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Next.js standalone server plus static assets.
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
# Writable local-storage dir for the non-root user.
RUN mkdir -p /app/storage \
    && chown -R node:node /app
USER node
EXPOSE 3000
# /api/config is public; confirms the server answers HTTP.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/config').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
