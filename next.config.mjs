/** @type {import('next').NextConfig} */

const isProd = process.env.NODE_ENV === 'production';

const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  // PostHog capture endpoints (optional replay integration) are the only
  // third-party connections the app can make; the SDK and its script are
  // bundled, so script-src stays 'self'.
  "connect-src 'self' blob: https://us.i.posthog.com https://eu.i.posthog.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const nextConfig = {
  reactStrictMode: true,
  // Constrain Turbopack's workspace root to this repo. A stray package-lock.json
  // in the home directory otherwise becomes the inferred root and Turbopack
  // scans outside the project — `next build` tried to allocate ~8.6 GB and
  // crashed. OpenNext runs `next build` itself, so this must live here.
  turbopack: { root: import.meta.dirname },
  // Emit .next/standalone when NEXT_OUTPUT=standalone (set by the Dockerfile).
  ...(process.env.NEXT_OUTPUT === 'standalone' ? { output: 'standalone' } : {}),
  // Native Node modules / binaries must run on the Node.js runtime, not be bundled.
  // (Next 15: moved from experimental.serverComponentsExternalPackages to the
  // top-level serverExternalPackages.)
  serverExternalPackages: [
    'ffmpeg-static',
    '@ffprobe-installer/ffprobe',
    'bcryptjs',
    // NOTE: 'jose' must NOT be listed here — it is ESM-only, so keeping it
    // external makes webpack emit runtime `import('jose')`, which the pkg
    // snapshot cannot resolve (ERR_MODULE_NOT_FOUND). Bundling it works.
    'ioredis',
    '@aws-sdk/client-s3',
    '@aws-sdk/s3-request-presigner',
    '@prisma/client', // keep the Prisma runtime external so the generated client + engine are traced, not bundled
    // OpenNext's documented pair for patching the generated client for Workers.
    '.prisma/client',
  ],
  // Types are checked by `npm run typecheck` in CI. Repeating it inside the
  // build costs about 30 s, and Freebuff's prepare step has a 5-minute budget.
  typescript: { ignoreBuildErrors: true },
  // Ensure the generated Prisma Client + query engine ship with standalone output.
  // (Next 15: promoted from experimental.outputFileTracingIncludes to top level.)
  outputFileTracingIncludes: {
    '/**': ['./node_modules/@prisma/client/**', './node_modules/.prisma/**'],
  },
  // `.prisma/client/wasm` (Prisma's Workers engine entry) is misclassified as
  // a relative import by Next's handleExternals — it tests request.startsWith('.'),
  // so serverExternalPackages can never match it and webpack tries to parse
  // query_engine_bg.wasm itself ("module is not flagged as WebAssembly").
  // Claim these requests explicitly: the literal require() then survives to
  // OpenNext's esbuild stage, whose wrangler-external plugin routes the
  // .wasm import to wrangler's bundler for workerd.
  webpack: (config, { isServer }) => {
    if (isServer && Array.isArray(config.externals)) {
      config.externals.push(({ request }, callback) => {
        if (request && request.startsWith('.prisma/client')) {
          return callback(null, `commonjs ${request}`);
        }
        callback();
      });
    }
    return config;
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
          ...(isProd ? [{ key: 'Content-Security-Policy', value: csp }] : []),
        ],
      },
    ];
  },
};

export default nextConfig;
