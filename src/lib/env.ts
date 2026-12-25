import 'server-only';
import { z } from 'zod';

// ---------------------------------------------------------------- helpers
const num = (dflt: number) =>
  z.preprocess((v) => (v === undefined || v === '' ? dflt : Number(v)), z.number().int().nonnegative());

const bool = (dflt: boolean) =>
  z.preprocess((v) => (v === undefined || v === '' ? dflt : String(v).trim().toLowerCase() === 'true'), z.boolean());

// ---------------------------------------------------------------- schema
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  APP_URL: z.string().url().default('http://localhost:3000'),
  SESSION_TTL_DAYS: num(7),

  // M19A: Google OAuth/OIDC (identity sign-in). Optional — empty values mean
  // Google auth is disabled and the app boots/builds/tests identically.
  // Secrets stay in .env.local (gitignored); never committed, never exposed
  // to client code. The callback origin derives from APP_URL.
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),

  // Pocket TTS is the sole supported voice engine (v1.2.0). Legacy engine
  // values ('chatterbox', 'obi') are no longer valid configuration and fail
  // env validation.
  VOICE_PROVIDER: z.enum(['mock', 'elevenlabs', 'selfhosted', 'pocket']).default('mock'),
  ELEVENLABS_API_KEY: z.string().default(''),
  ELEVENLABS_MODEL_ID: z.string().default('eleven_multilingual_v2'),
  // Shared with the self-hosted XTTS wrapper.
  SELFHOSTED_BASE_URL: z.string().url().default('http://127.0.0.1:8000'),
  SELFHOSTED_API_KEY: z.string().default(''),

  // Pocket TTS server (Kyutai pocket-tts; the sole voice engine, see
  // selfhosted/pocket/server.py).
  POCKET_BASE_URL: z.string().url().default('http://127.0.0.1:8010'),
  POCKET_API_KEY: z.string().default(''),

  // Local Ollama for the optional delivery-instruction resolver (Mode 2).
  // Empty OLLAMA_URL disables the LLM resolver; the keyword resolver always
  // remains as a fallback. OLLAMA_TIMEOUT_MS bounds one resolution attempt
  // (large CPU models can take minutes to load — raise it if you want to wait
  // for cold loads; the fallback still answers immediately after the timeout).
  OLLAMA_URL: z.string().default('http://127.0.0.1:11434'),
  OLLAMA_MODEL: z.string().default('qwen3-4b-8k:latest'),
  // Profile-based timeouts are used by the Director analyzer.
  // This value is a fallback for non-profile code paths.
  OLLAMA_TIMEOUT_MS: num(120000),

  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('./storage'),
  S3_ENDPOINT: z.string().default(''),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default(''),
  S3_ACCESS_KEY_ID: z.string().default(''),
  S3_SECRET_ACCESS_KEY: z.string().default(''),
  S3_FORCE_PATH_STYLE: bool(false),

  REDIS_URL: z.string().default(''),

  // M19b: shared secret a generation node presents to /api/internal/jobs/*.
  // Empty disables the internal jobs API. Never logged or serialized.
  GENERATION_NODE_TOKEN: z
    .string()
    .default('')
    .refine((v) => v === '' || v.length >= 32, 'GENERATION_NODE_TOKEN must be at least 32 characters'),
  // M19b: when set, the whole site asks for this password (src/middleware.ts).
  // For keeping a published site private while it is tested.
  VOCLONE_SITE_PASSWORD: z.string().default(''),
  // M19b: `worker` runs this server as a generation node for the hosted site
  // at VOCLONE_HOSTED_URL (src/lib/node-worker.ts). Empty: a normal server.
  VOCLONE_NODE_ROLE: z.enum(['', 'worker']).default(''),
  VOCLONE_HOSTED_URL: z.string().default(''),
  // Stable name for this node in the hosted site's status; defaults to the hostname.
  VOCLONE_NODE_ID: z.string().default(''),

  VOCLONE_MIN_SAMPLE_SECONDS: num(5),
  VOCLONE_MAX_SAMPLE_SECONDS: num(600),
  VOCLONE_MAX_SAMPLES_PER_PROFILE: num(8),
  VOCLONE_MAX_SAMPLE_BYTES: num(25 * 1024 * 1024),

  VOCLONE_MAX_TEXT_LENGTH: num(2000),
  VOCLONE_MIN_TEXT_LENGTH: num(10),
  VOCLONE_GENERATIONS_PER_HOUR: num(20),
  VOCLONE_GENERATIONS_PER_DAY: num(100),
  VOCLONE_MONTHLY_GENERATION_LIMIT: num(200),
  VOCLONE_STORAGE_QUOTA_BYTES: num(1024 * 1024 * 1024),

  VOCLONE_REQUIRE_AUDIBLE_DISCLOSURE: bool(false),
  VOCLONE_BLOCKED_NAMES: z.string().default(''),
  VOCLONE_ALLOW_ANONYMOUS_ABUSE_REPORTS: bool(true),

  VOCLONE_FFMPEG_PATH: z.string().default(''),
  VOCLONE_FFPROBE_PATH: z.string().default(''),

  // Optional path to a custom pronunciation dictionary JSON file
  // ({"word": "pronunciation-friendly spelling"}), merged over the built-in
  // defaults. See src/lib/pronunciation.ts.
  VOCLONE_PRONUNCIATION_FILE: z.string().default(''),

  // Built-in auto-lookup adapter (tier 5 of the lookup chain): the Free
  // Dictionary API (Wiktionary-derived, no key) for unknown English words,
  // converted to pronunciation-friendly spellings. Set false to disable ALL
  // outbound pronunciation lookups. Failures are logged and skipped —
  // generation never fails because this service is down.
  VOCLONE_PRONUNCIATION_LOOKUP_ENABLED: bool(true),
  // Optional override for the built-in adapter (tier 5). When set, lookups
  // call GET {url}?word=…&language=… expecting JSON
  // { "ipa": "…", "text": "pronunciation-friendly spelling" } instead.
  // Results are cached in the DB either way.
  VOCLONE_PRONUNCIATION_LOOKUP_URL: z.string().default(''),
  // Hard timeout for a single external lookup (ms).
  VOCLONE_PRONUNCIATION_LOOKUP_TIMEOUT_MS: num(2500),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export type Env = z.infer<typeof envSchema>;

// ---------------------------------------------------------------- validate
const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
  throw new Error(`Invalid environment configuration. ${issues}`);
}

export const env = parsed.data;
