// scripts/package-exe.mjs — package VoxClone Studio as a single Windows .exe.
//
// Pipeline: regenerate the SQLite Prisma client -> `next build` with the
// standalone output -> stage it (static + public + runtime binaries) -> inject
// a bootstrap entry -> run @yao-pkg/pkg to produce dist/VoxCloneStudio.exe.
//
// The exe bundles the entire web app (UI, API, SQLite DB bootstrap, ffmpeg and
// ffprobe). Optional voice servers (Chatterbox, Pocket) are separate Python
// processes and are intentionally NOT bundled.
//
// Requires: Node 20+, Windows x64. Run: npm run build:exe
import { userInfo } from 'node:os';
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const stage = join(root, 'dist', 'pkg-stage');
// Release 1.1.0: emit a versioned exe. The previous release artifact
// (dist/VoxCloneStudio.exe, possibly running) is never overwritten.
const versionLock = JSON.parse(readFileSync(join(root, 'release', 'version-lock.json'), 'utf8'));
const outFile = join(root, 'dist', `VoxCloneStudio-${versionLock.voxclone.version}.exe`);

function run(cmd, cwd = root, env = {}) {
  execSync(cmd, { stdio: 'inherit', cwd, env: { ...process.env, ...env } });
}

/** Find a binary by name under a directory (bounded depth). */
function findBinary(dir, name, depth = 0) {
  if (depth > 8 || !existsSync(dir)) return null;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      const hit = findBinary(full, name, depth + 1);
      if (hit) return hit;
    } else if (ent.name === name) {
      return full;
    }
  }
  return null;
}

if (process.platform !== 'win32' || process.arch !== 'x64') {
  console.error(`Packaging currently targets Windows x64 only (this machine: ${process.platform}/${process.arch}).`);
  process.exit(1);
}

// The generated client must be the SQLite one. Skip regeneration when it
// already is: re-generating while the dev server runs fails with EPERM because
// Windows locks the loaded query-engine DLL.
function sqliteClientInSync() {
  try {
    const idx = readFileSync(join(root, 'node_modules', '.prisma', 'client', 'index.js'), 'utf8');
    return /\bsqlite\b/.test(idx) && !/\bpostgresql\b/.test(idx);
  } catch {
    return false;
  }
}

if (sqliteClientInSync()) {
  console.log('\n[1/6] SQLite Prisma client already in sync — skipping prisma generate.');
} else {
  console.log('\n[1/6] Regenerating the SQLite Prisma client…');
  try {
    run('npx prisma generate --schema prisma/schema.sqlite.prisma', root, { DATABASE_URL: 'file:./dev.db' });
  } catch (err) {
    console.error(
      '\nprisma generate failed (the dev server holds a lock on the query engine DLL).\n' +
        'Stop the dev server (or close the Preview tab) and run `npm run build:exe` again.'
    );
    process.exit(1);
  }
}

console.log('\n[2/6] Building the Next.js standalone output…');
run('npx next build', root, {
  NODE_ENV: 'production',
  NEXT_OUTPUT: 'standalone',
  NEXT_TELEMETRY_DISABLED: '1',
  DATABASE_URL: 'file:./dev.db',
  JWT_SECRET: 'build-time-placeholder-only-0123456789abcdef0123456789abcdef',
  APP_URL: 'http://localhost:3000',
  // Pocket TTS is the sole voice engine (v1.2.0); it is the shipped default.
  VOICE_PROVIDER: 'pocket',
  STORAGE_DRIVER: 'local',
});

const standalone = join(root, '.next', 'standalone');

console.log('\n[3/6] Staging the standalone output…');
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(standalone, stage, { recursive: true });
cpSync(join(root, '.next', 'static'), join(stage, '.next', 'static'), { recursive: true });
if (existsSync(join(root, 'public'))) cpSync(join(root, 'public'), join(stage, 'public'), { recursive: true });

// Next's standalone trace strips large platform binaries (ffmpeg.exe and the
// ffprobe platform packages). Copy them from the real node_modules so the exe
// can extract them at first launch.
const nativeBins = [
  ['ffmpeg-static/ffmpeg.exe', 'ffmpeg-static/ffmpeg.exe'],
  ['@ffprobe-installer/win32-x64/ffprobe.exe', '@ffprobe-installer/win32-x64/ffprobe.exe'],
  ['@ffprobe-installer/win32-x64/package.json', '@ffprobe-installer/win32-x64/package.json'],
];
for (const [relSrc, relDest] of nativeBins) {
  const src = join(root, 'node_modules', relSrc);
  const dest = join(stage, 'node_modules', relDest);
  if (!existsSync(src)) {
    console.warn(`WARN: ${relSrc} not found in the project node_modules — audio features will degrade.`);
    continue;
  }
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest);
  console.log(`   copied ${relSrc} -> stage`);
}

// A fresh install ships with no data. Create an empty, schema-only SQLite
// database that the exe copies into the user-data dir on first launch.
console.log('   creating bootstrap.db (empty schema)…');
const bootstrapTmp = join(root, 'dist', 'bootstrap-tmp.db');
rmSync(bootstrapTmp, { force: true });
run('npx prisma db push --schema prisma/schema.sqlite.prisma --skip-generate --accept-data-loss', root, {
  DATABASE_URL: `file:${bootstrapTmp.replace(/\\/g, '/')}`,
});
cpSync(bootstrapTmp, join(stage, 'bootstrap.db'));
rmSync(bootstrapTmp, { force: true });

// Locate the runtime binaries inside the staged node_modules (they are
// embedded as pkg assets and extracted to disk at first launch).
const rel = (p) => p.slice(stage.length + 1).replace(/\\/g, '/');
const ffmpegSrc = findBinary(join(stage, 'node_modules', 'ffmpeg-static'), 'ffmpeg.exe');
const ffprobeSrc = findBinary(join(stage, 'node_modules', '@ffprobe-installer'), 'ffprobe.exe');
const engineSrc = join(stage, 'node_modules', '.prisma', 'client', 'query_engine-windows.dll.node');

for (const [label, p] of [
  ['ffmpeg.exe', ffmpegSrc],
  ['ffprobe.exe', ffprobeSrc],
  ['Prisma query engine', engineSrc],
]) {
  if (!p || !existsSync(p)) {
    console.warn(`WARN: ${label} not found in the staged build — ${
      p === engineSrc ? 'the exe will not start' : 'audio features will degrade'
    }.`);
  }
}

console.log('\n[4/6] Injecting the bootstrap entry…');
const jwtSecret = randomBytes(32).toString('hex');
const stamp = `v1-${Date.now()}`;
const entry = readFileSync(join(root, 'scripts', 'exe-entry.template.cjs'), 'utf8')
  .replaceAll('__JWT_SECRET__', jwtSecret)
  .replaceAll('__STAMP__', stamp)
  .replaceAll('__VERSION__', JSON.parse(readFileSync(join(root, 'release', 'version-lock.json'), 'utf8')).voxclone.version)
  .replaceAll('__ENGINE_SRC__', 'node_modules/.prisma/client/query_engine-windows.dll.node')
  .replaceAll('__FFMPEG_SRC__', ffmpegSrc ? rel(ffmpegSrc) : '__MISSING__')
  .replaceAll('__FFPROBE_SRC__', ffprobeSrc ? rel(ffprobeSrc) : '__MISSING__');
// pkg runs from a virtual snapshot: `process.chdir(__dirname)` in the generated
// standalone server.js would crash with ENOENT. Patch it to fall back to a real
// writable directory (VOCLONE_APP_DIR, set by the bootstrap entry).
const serverJsPath = join(stage, 'server.js');
let serverJs = readFileSync(serverJsPath, 'utf8');
if (serverJs.includes('process.chdir(__dirname)')) {
  serverJs = serverJs.replace(
    'process.chdir(__dirname)',
    'try { process.chdir(__dirname) } catch (err) { process.chdir(process.env.VOCLONE_APP_DIR || process.cwd()) }'
  );
  writeFileSync(serverJsPath, serverJs);
  console.log('   patched server.js chdir for the pkg snapshot');
} else {
  // A missing patch means the exe would crash on launch — fail the build.
  throw new Error('server.js chdir line not found — cannot patch for the pkg snapshot. Aborting build.');
}

writeFileSync(join(stage, 'exe-entry.cjs'), entry);

// Offline engine services + bundled server scripts. These live in the pkg
// snapshot as assets: exe-engine-services.cjs is required by the bootstrap
// entry (snapshot-resolvable relative require); the Python server scripts are
// extracted to disk at runtime (Python cannot read the virtual snapshot).
cpSync(join(root, 'scripts', 'exe-engine-services.cjs'), join(stage, 'exe-engine-services.cjs'));
mkdirSync(join(stage, 'selfhosted', 'pocket'), { recursive: true });
cpSync(join(root, 'selfhosted', 'pocket', 'server.py'), join(stage, 'selfhosted', 'pocket', 'server.py'));
// Chatterbox is no longer part of VoxClone (v1.2.0 consolidation): nothing
// outside the Pocket engine is bundled or referenced at runtime.

writeFileSync(
  join(stage, 'pkg.config.json'),
  JSON.stringify(
    {
      targets: ['node22-win-x64'],
      assets: [
        '.next/**/*', 'public/**/*', 'node_modules/**/*', 'package.json', 'server.js', 'bootstrap.db',
        // Offline engine services: the bootstrap entry requires this module to
        // start the installed/bundled local engines (Chatterbox, Pocket).
        'exe-engine-services.cjs',
        // Pocket TTS server script (extracted to disk at runtime — Python
        // cannot read the pkg snapshot directly).
        'selfhosted/pocket/server.py',
      ],
      noBytecode: true,
    },
    null,
    2
  )
);

// ------------------------------------------------- sanitize build paths
// The standalone build embeds the build machine's absolute prefix inside
// Next's App Router manifests and module-identity strings (clientModules
// maps, registerClientReference proxies, route definitions, and the
// required-server-files config echo). These are identity strings — the
// paths never need to exist at runtime — so rewrite the prefix uniformly
// before packaging so the shipped exe carries no build-machine username.
// A uniform replacement preserves every internal reference (the paths are
// keys, not locations), NUL-byte-containing files (SQLite, native binaries)
// are skipped untouched, and the post-rewrite scan fails the build if any
// occurrence survives.
console.log('\n   sanitizing embedded build paths…');
const neutralPrefix = 'C:\\voxclone-build';
const escForm = (s) => s.replaceAll('\\', '\\\\'); // JSON/JS-literal escaped form (dominant in manifests)
const buildUser = userInfo().username;
const oldEsc = escForm(root);
const newEsc = escForm(neutralPrefix);
let sanitizedFiles = 0;
let sanitizedOccurrences = 0;
const sanitizeWalk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      sanitizeWalk(p);
      continue;
    }
    if (st.size === 0 || st.size > 16 * 1024 * 1024) continue; // perf cap; all leak carriers are small text
    const buf = readFileSync(p);
    if (buf.includes(0)) continue; // binary (SQLite pages, native binaries) — never rewrite
    if (!buf.includes(Buffer.from(buildUser, 'utf8'))) continue; // fast gate: every path shape contains the username
    let text = buf.toString('utf8');
    // Pass 1: exact string shapes — the JSON/JS escaped form and the raw form
    // (the two never overlap as substrings, so order is safe).
    text = text.replaceAll(oldEsc, newEsc).replaceAll(root, neutralPrefix);
    // Pass 2: any consistent backslash-escaping depth (JSON-in-JSON shapes
    // like C:\\\\Users\\\\<user>… inside compiled server code), matched via a
    // captured backslash-run backreference, plus the forward-slash shape.
    const seg = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const depthRe = new RegExp(`C:(\\\\+)${seg('Users')}\\1${seg(buildUser)}\\1${seg('voxclone-studio')}`, 'g');
    text = text.replace(depthRe, (m, bs) => `C:${bs}voxclone-build`);
    text = text.replaceAll(`C:/Users/${buildUser}/voxclone-studio`, 'C:/voxclone-build');
    writeFileSync(p, text);
    sanitizedFiles += 1;
    sanitizedOccurrences += (buf.toString('utf8').match(new RegExp(seg(buildUser), 'g')) || []).length;
  }
};
sanitizeWalk(stage);
let residual = 0;
const verifyWalk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      verifyWalk(p);
      continue;
    }
    if (st.size === 0 || st.size > 64 * 1024 * 1024) continue;
    const buf = readFileSync(p);
    if (buf.includes(Buffer.from('Users', 'utf8')) && buf.includes(Buffer.from(buildUser, 'utf8')) && !buf.includes(0)) {
      residual += 1;
      console.warn(`   RESIDUAL dev-path in ${p.slice(stage.length + 1)}`);
    }
  }
};
verifyWalk(stage);
if (residual > 0) {
  throw new Error(`${residual} staged file(s) still contain the build-machine path — aborting so it cannot ship.`);
}
console.log(`   rewrote ${sanitizedOccurrences} path occurrence(s) across ${sanitizedFiles} file(s); zero residuals.`);

console.log('\n[5/6] Packaging with @yao-pkg/pkg (downloads the Node 22 base binary on first run)…');
run(`npx pkg exe-entry.cjs -c pkg.config.json -o ../${basename(outFile)}`, stage);

console.log('\n[6/6] Done.');
const size = existsSync(outFile) ? statSync(outFile).size : 0;
console.log(`\n✅ ${outFile}`);
console.log(`   Size: ${(size / 1024 / 1024).toFixed(1)} MB`);
console.log('   Launch it: double-click, or set PORT to change the port.');
