// D1 schema bootstrap for the Cloudflare Workers deployment.
//
// There is no SQL console in the Sites pipeline, so the initial schema is
// applied from controlled server-side code: the first Prisma call on the D1
// path runs `ensureD1Schema(env.DB)` once per isolate (the `ready` promise in
// db.ts gates every query behind it).
//
// The schema is an ordered list of versions (D1_MIGRATIONS below); each is
// applied once and recorded in schema_migrations. 0001 is verbatim Prisma
// output from:
//   npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.sqlite.prisma --script
// prisma/d1/<version>.sql holds each version's SQL for wrangler d1 execute.
//
// After changing prisma/schema.prisma: run `npm run db:sqlite:schema`, add the
// next version here and as prisma/d1/<version>.sql, never edit an applied
// one. tests/unit-d1-schema-drift.test.ts fails until the versions, applied
// in order, produce exactly the Prisma schema.
//
// CREATE TABLE / CREATE INDEX are made idempotent at runtime (IF NOT EXISTS)
// so concurrent cold-starts of fresh environments converge instead of racing.
// Any other statement in a later version must be safe to run twice.

/** Structural slice of the Workers D1 binding this module needs. */
export interface D1StmtLike {
  bind(...values: unknown[]): D1StmtLike;
  first(): Promise<unknown>;
  run(): Promise<unknown>;
}

export interface D1ExecLike {
  prepare(sql: string): D1StmtLike;
}

const SCHEMA_MIGRATIONS_DDL = `CREATE TABLE IF NOT EXISTS "schema_migrations" (
  "version" TEXT NOT NULL PRIMARY KEY,
  "applied_at" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);`;

const INIT_DDL = `-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'user',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "deletedAt" DATETIME
);

-- CreateTable
CREATE TABLE "AuthIdentity" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerSubject" TEXT NOT NULL,
    "providerEmail" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AuthIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VoiceProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "speakerName" TEXT NOT NULL,
    "description" TEXT,
    "language" TEXT NOT NULL DEFAULT 'en-US',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "providerName" TEXT NOT NULL DEFAULT 'mock',
    "providerProfileId" TEXT,
    "providerStatus" TEXT,
    "providerError" TEXT,
    "providerData" TEXT,
    "sampleCount" INTEGER NOT NULL DEFAULT 0,
    "consentConfirmedAt" DATETIME,
    "authorizationType" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "deletedAt" DATETIME,
    CONSTRAINT "VoiceProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VoiceSample" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "voiceProfileId" TEXT NOT NULL,
    "originalFilename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "normalizedStorageKey" TEXT,
    "sizeBytes" INTEGER NOT NULL,
    "durationSeconds" REAL NOT NULL,
    "sampleRate" INTEGER,
    "channels" INTEGER,
    "sha256" TEXT NOT NULL,
    "qualityWarnings" TEXT,
    "meanVolumeDb" REAL,
    "maxVolumeDb" REAL,
    "status" TEXT NOT NULL DEFAULT 'ready',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" DATETIME,
    CONSTRAINT "VoiceSample_voiceProfileId_fkey" FOREIGN KEY ("voiceProfileId") REFERENCES "VoiceProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "voiceProfileId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "speakerName" TEXT NOT NULL,
    "authorizationType" TEXT NOT NULL,
    "declaration" TEXT NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "consentedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ConsentRecord_voiceProfileId_fkey" FOREIGN KEY ("voiceProfileId") REFERENCES "VoiceProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ConsentRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SpeechGeneration" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "voiceProfileId" TEXT,
    "voiceProfileName" TEXT,
    "text" TEXT NOT NULL,
    "textLength" INTEGER NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en-US',
    "speed" REAL NOT NULL DEFAULT 1,
    "stability" REAL NOT NULL DEFAULT 0.5,
    "style" TEXT,
    "cfgStrength" REAL,
    "seed" INTEGER,
    "fixDuration" REAL,
    "targetRms" REAL,
    "crossFadeDuration" REAL,
    "removeSilence" BOOLEAN,
    "swaySamplingCoef" REAL,
    "odeMethod" TEXT,
    "pauseProfile" TEXT,
    "pitchSemitones" INTEGER,
    "deliveryInstructions" TEXT,
    "quality" TEXT NOT NULL DEFAULT 'balanced',
    "synthesisSeconds" REAL,
    "outputFormat" TEXT NOT NULL DEFAULT 'wav',
    "storageKey" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "durationSeconds" REAL NOT NULL,
    "providerName" TEXT NOT NULL,
    "disclosureIncluded" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'complete',
    "error" TEXT,
    "parentGenerationId" TEXT,
    "kind" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" DATETIME,
    CONSTRAINT "SpeechGeneration_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SpeechGeneration_voiceProfileId_fkey" FOREIGN KEY ("voiceProfileId") REFERENCES "VoiceProfile" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PronunciationOverride" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "word" TEXT NOT NULL,
    "replacement" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PronunciationOverride_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "currentPeriodStart" DATETIME NOT NULL,
    "currentPeriodEnd" DATETIME NOT NULL,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "provider" TEXT,
    "providerCustomerId" TEXT,
    "providerSubscriptionId" TEXT,
    "creditsUsed" INTEGER NOT NULL DEFAULT 0,
    "adminAdjustment" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Subscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "UsageLedger" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "subscriptionId" TEXT,
    "operation" TEXT NOT NULL,
    "engine" TEXT,
    "generationId" TEXT,
    "jobId" TEXT,
    "idempotencyKey" TEXT,
    "estimatedCredits" INTEGER NOT NULL DEFAULT 0,
    "reservedCredits" INTEGER NOT NULL DEFAULT 0,
    "settledCredits" INTEGER NOT NULL DEFAULT 0,
    "releasedCredits" INTEGER NOT NULL DEFAULT 0,
    "durationSeconds" REAL,
    "multiplier" REAL NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'reserved',
    "metadata" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "UsageLedger_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "UsageLedger_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PronunciationCache" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "word" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en-US',
    "ipa" TEXT,
    "ttsText" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'local',
    "isUserOverride" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "resourceType" TEXT,
    "resourceId" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "metadata" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "UsageRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "generations" INTEGER NOT NULL DEFAULT 0,
    "audioSeconds" REAL NOT NULL DEFAULT 0,
    "storageBytes" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "UsageRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AbuseReport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reporterEmail" TEXT,
    "voiceProfileId" TEXT,
    "userId" TEXT,
    "reason" TEXT NOT NULL,
    "details" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AbuseReport_voiceProfileId_fkey" FOREIGN KEY ("voiceProfileId") REFERENCES "VoiceProfile" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AbuseReport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "AuthIdentity_userId_idx" ON "AuthIdentity"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthIdentity_provider_providerSubject_key" ON "AuthIdentity"("provider", "providerSubject");

-- CreateIndex
CREATE UNIQUE INDEX "AuthIdentity_userId_provider_key" ON "AuthIdentity"("userId", "provider");

-- CreateIndex
CREATE INDEX "VoiceProfile_userId_deletedAt_idx" ON "VoiceProfile"("userId", "deletedAt");

-- CreateIndex
CREATE INDEX "VoiceProfile_userId_status_idx" ON "VoiceProfile"("userId", "status");

-- CreateIndex
CREATE INDEX "VoiceSample_voiceProfileId_idx" ON "VoiceSample"("voiceProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "ConsentRecord_voiceProfileId_key" ON "ConsentRecord"("voiceProfileId");

-- CreateIndex
CREATE INDEX "ConsentRecord_userId_idx" ON "ConsentRecord"("userId");

-- CreateIndex
CREATE INDEX "SpeechGeneration_userId_createdAt_idx" ON "SpeechGeneration"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "SpeechGeneration_parentGenerationId_idx" ON "SpeechGeneration"("parentGenerationId");

-- CreateIndex
CREATE INDEX "PronunciationOverride_userId_idx" ON "PronunciationOverride"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PronunciationOverride_userId_word_key" ON "PronunciationOverride"("userId", "word");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_userId_key" ON "Subscription"("userId");

-- CreateIndex
CREATE INDEX "Subscription_planId_status_idx" ON "Subscription"("planId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "UsageLedger_idempotencyKey_key" ON "UsageLedger"("idempotencyKey");

-- CreateIndex
CREATE INDEX "UsageLedger_userId_createdAt_idx" ON "UsageLedger"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "UsageLedger_subscriptionId_idx" ON "UsageLedger"("subscriptionId");

-- CreateIndex
CREATE INDEX "UsageLedger_generationId_idx" ON "UsageLedger"("generationId");

-- CreateIndex
CREATE INDEX "PronunciationCache_language_idx" ON "PronunciationCache"("language");

-- CreateIndex
CREATE UNIQUE INDEX "PronunciationCache_word_language_key" ON "PronunciationCache"("word", "language");

-- CreateIndex
CREATE INDEX "AuditEvent_userId_createdAt_idx" ON "AuditEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_action_createdAt_idx" ON "AuditEvent"("action", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "UsageRecord_userId_period_key" ON "UsageRecord"("userId", "period");

-- CreateIndex
CREATE INDEX "AbuseReport_status_createdAt_idx" ON "AbuseReport"("status", "createdAt");
`;

export interface D1Migration {
  /** Sorts in apply order; also the prisma/d1/<version>.sql file name. */
  version: string;
  sql: string;
}

// M19b — shared rate-limit counters (D1Store in rate-limit.ts).
const RATE_LIMIT_DDL = `-- CreateTable
CREATE TABLE "RateLimitBucket" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "count" INTEGER NOT NULL,
    "resetAt" BIGINT NOT NULL
);

-- CreateIndex
CREATE INDEX "RateLimitBucket_resetAt_idx" ON "RateLimitBucket"("resetAt");
`;

// M19b — the hosted job queue and generation-node heartbeats (jobs.ts).
const JOBS_DDL = `-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "leaseOwner" TEXT,
    "leaseExpiresAt" BIGINT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT NOT NULL,
    "result" TEXT,
    "error" TEXT,
    "createdAt" BIGINT NOT NULL,
    "updatedAt" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "NodeHeartbeat" (
    "nodeId" TEXT NOT NULL PRIMARY KEY,
    "lastSeenAt" BIGINT NOT NULL,
    "engines" TEXT NOT NULL,
    "version" TEXT NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "Job_idempotencyKey_key" ON "Job"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Job_status_createdAt_idx" ON "Job"("status", "createdAt");
`;

/** Every schema version, in apply order. Append only. */
export const D1_MIGRATIONS: ReadonlyArray<D1Migration> = [
  { version: '0001_init', sql: INIT_DDL },
  { version: '0002_rate_limit', sql: RATE_LIMIT_DDL },
  { version: '0003_jobs', sql: JOBS_DDL },
];

/** Prisma's raw output, rewritten so every statement can re-run safely. */
function idempotentDdl(sql: string): string {
  return sql
    .replace(/\bCREATE TABLE "/g, 'CREATE TABLE IF NOT EXISTS "')
    .replace(/\bCREATE (UNIQUE )?INDEX "/g, 'CREATE $1INDEX IF NOT EXISTS "');
}

let ensuring: Promise<void> | null = null;

/**
 * D1's `exec()` splits on newlines, which shatters multi-line statements
 * (it failed mid-way through `CREATE TABLE … (`). Statements are therefore
 * split here — the generated DDL contains no semicolons inside literals —
 * and executed one at a time through prepare().run(), which accepts a full
 * multi-line statement.
 */
function statements(sql: string): string[] {
  return sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

async function isApplied(db: D1ExecLike, version: string): Promise<boolean> {
  try {
    const row = await db.prepare(`SELECT "version" FROM "schema_migrations" WHERE "version" = ?`).bind(version).first();
    return Boolean(row);
  } catch {
    // schema_migrations does not exist yet — nothing is applied.
    return false;
  }
}

/**
 * Bring a D1 database up to the latest schema version. Safe under concurrent
 * cold-starts: statements are IF NOT EXISTS, and each version row is written
 * only after that version's DDL passes, so a failure part-way through leaves
 * it unrecorded and it is re-applied on the next attempt. Versions already
 * recorded are skipped; once per isolate when everything is current.
 */
export function ensureD1Schema(db: D1ExecLike, migrations: ReadonlyArray<D1Migration> = D1_MIGRATIONS): Promise<void> {
  ensuring ??= (async () => {
    const pending: D1Migration[] = [];
    for (const migration of migrations) {
      if (!(await isApplied(db, migration.version))) pending.push(migration);
    }
    if (pending.length === 0) return;
    for (const stmt of statements(SCHEMA_MIGRATIONS_DDL)) await db.prepare(stmt).run();
    for (const migration of pending) {
      for (const stmt of statements(idempotentDdl(migration.sql))) await db.prepare(stmt).run();
      await db
        .prepare(`INSERT OR IGNORE INTO "schema_migrations" ("version") VALUES (?)`)
        .bind(migration.version)
        .run();
    }
  })().catch((error: unknown) => {
    // Forget the failure so the next query retries instead of the isolate
    // replaying this rejection until it is recycled.
    ensuring = null;
    throw error;
  });
  return ensuring;
}
