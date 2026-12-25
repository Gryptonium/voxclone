// Runs before every test file. Must set env vars BEFORE src modules import env.ts.
import { vi } from 'vitest';

// The `server-only` package throws outside a React-server bundling context;
// tests run in plain Node, so it must be neutralized.
vi.mock('server-only', () => ({}));

(process.env as Record<string, string | undefined>).NODE_ENV = 'test';
process.env.DATABASE_URL = 'file:./test.db'; // resolved relative to prisma/schema.sqlite.prisma → prisma/test.db
process.env.JWT_SECRET = 'test-only-secret-abcdefghijklmnopqrstuvwxyz0123456789';
process.env.APP_URL = 'http://localhost:3000';
process.env.SESSION_TTL_DAYS = '7';

process.env.VOICE_PROVIDER = 'mock';
process.env.ELEVENLABS_API_KEY = '';

// M19A: test-only Google OAuth client values (not real credentials). They
// must be present BEFORE src modules parse env.ts; the OIDC flow tests
// override the provider boundary itself with a stub Configuration.
process.env.GOOGLE_CLIENT_ID = 'test-client-id';
process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';

// Keep engine servers out of unit/integration tests: the suite must be
// hermetic (the live-server e2e files opt INTO the engine themselves). Port 9
// is closed, so providers fail fast and integration tests settle instantly.
process.env.POCKET_BASE_URL = 'http://127.0.0.1:9';

process.env.STORAGE_DRIVER = 'local';
process.env.STORAGE_LOCAL_DIR = './tests/.tmp-storage';
process.env.REDIS_URL = '';

process.env.VOCLONE_MIN_SAMPLE_SECONDS = '2';
process.env.VOCLONE_MAX_SAMPLE_SECONDS = '600';
process.env.VOCLONE_MAX_SAMPLES_PER_PROFILE = '8';
process.env.VOCLONE_MAX_SAMPLE_BYTES = '1000000'; // 1 MB — keeps oversized-file tests fast
process.env.VOCLONE_MAX_TEXT_LENGTH = '2000';
process.env.VOCLONE_MIN_TEXT_LENGTH = '10';
process.env.VOCLONE_GENERATIONS_PER_HOUR = '20';
process.env.VOCLONE_GENERATIONS_PER_DAY = '100';
process.env.VOCLONE_MONTHLY_GENERATION_LIMIT = '200';
process.env.VOCLONE_STORAGE_QUOTA_BYTES = '1073741824';
process.env.VOCLONE_REQUIRE_AUDIBLE_DISCLOSURE = 'false';
process.env.VOCLONE_ALLOW_ANONYMOUS_ABUSE_REPORTS = 'true';
process.env.LOG_LEVEL = 'error';

// Point the delivery-instruction resolver away from any real Ollama so tests
// deterministically exercise the keyword fallback (never a live local model).
process.env.OLLAMA_URL = 'http://127.0.0.1:9'; // port 9 is closed
process.env.OLLAMA_MODEL = 'test-model';

// Keep the pronunciation auto-lookup hermetic: the built-in dictionary adapter
// is on by default in real deployments, but tests stub `fetch` and flip
// `env.VOCLONE_PRONUNCIATION_LOOKUP_ENABLED` on only where they exercise it.
process.env.VOCLONE_PRONUNCIATION_LOOKUP_ENABLED = 'false';
