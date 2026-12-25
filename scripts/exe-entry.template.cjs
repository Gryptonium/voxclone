'use strict';
// Bootstrap entry for the packaged VoxClone Studio .exe (built by
// scripts/package-exe.mjs). Runs BEFORE the Next.js standalone server so that:
//
//  1. The Prisma query engine, ffmpeg and ffprobe are extracted from the pkg
//     snapshot into a real, writable directory — pkg's virtual filesystem
//     cannot dlopen native binaries or spawn executables.
//  2. Every required env var is set with sensible defaults for a portable
//     desktop app. Real environment variables always win over defaults.
//
// Placeholders (__JWT_SECRET__, __STAMP__, __ENGINE_SRC__, __FFMPEG_SRC__,
// __FFPROBE_SRC__) are injected at packaging time.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

// Offline engine services (bundled next to this entry at packaging time):
// starts the Pocket TTS engine and points the app at it. All functions
// degrade gracefully — an unavailable engine is reported truthfully by the
// app's capability surfaces, never faked.
let engineServices = null;
try {
  engineServices = require('./exe-engine-services.cjs');
} catch (err) {
  console.warn(`engine services unavailable (${err.message}) — local engines will not be auto-started.`);
}

const STAMP = '__STAMP__';
const VERSION = '__VERSION__';
const JWT_SECRET = '__JWT_SECRET__';

// --------------------------------------------------------------- user data
function userDataDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.voxclone');
  return path.join(base, 'VoxCloneStudio');
}
const USER_DATA = userDataDir();
const RUNTIME = path.join(USER_DATA, 'runtime');
fs.mkdirSync(RUNTIME, { recursive: true });

// ----------------------------------------------------- extract native assets
function rmRecursive(dir) {
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) rmRecursive(full);
      else fs.unlinkSync(full);
    }
    fs.rmdirSync(dir);
  } catch {
    /* already gone */
  }
}

/**
 * Copy a binary embedded in the pkg snapshot to the runtime dir. Returns the
 * real path on disk, or null when the asset is missing (the caller decides
 * whether that is fatal — Prisma is, ffmpeg/ffprobe are not).
 */
function extract(relPath, destName) {
  try {
    const stampFile = path.join(RUNTIME, '.stamp');
    let stampOk = false;
    try {
      stampOk = fs.readFileSync(stampFile, 'utf8') === STAMP;
    } catch {
      /* first run */
    }
    if (!stampOk) {
      // New build of the exe: refresh every extracted binary.
      rmRecursive(RUNTIME);
      fs.mkdirSync(RUNTIME, { recursive: true });
      fs.writeFileSync(stampFile, STAMP);
    }
    const dest = path.join(RUNTIME, destName);
    if (!fs.existsSync(dest)) {
      const data = fs.readFileSync(path.join(__dirname, relPath)); // snapshot read
      fs.writeFileSync(dest, data);
    }
    return dest;
  } catch (err) {
    console.error(`extract failed for ${destName}: ${err.message}`);
    return null;
  }
}

const ENGINE = extract('__ENGINE_SRC__', 'query_engine-windows.dll.node');
const FFMPEG = extract('__FFMPEG_SRC__', 'ffmpeg.exe');
const FFPROBE = extract('__FFPROBE_SRC__', 'ffprobe.exe');

if (!ENGINE) console.error('WARNING: Prisma query engine missing — the app cannot start.');
if (!FFMPEG) console.warn('WARNING: ffmpeg missing — MP3 output and the audible disclosure will be unavailable.');
if (!FFPROBE) console.warn('WARNING: ffprobe missing — non-WAV sample validation will be unavailable.');

// --------------------------------------------------------------- env defaults
const PORT = process.env.PORT || '3000';
process.env.NODE_ENV = 'production';
process.env.PORT = PORT;
process.env.HOSTNAME = process.env.HOSTNAME || '127.0.0.1';
process.env.DATABASE_URL =
  process.env.DATABASE_URL || `file:${path.join(USER_DATA, 'voxclone.db').replace(/\\/g, '/')}`;
process.env.JWT_SECRET = process.env.JWT_SECRET || JWT_SECRET;
process.env.APP_URL = process.env.APP_URL || `http://localhost:${PORT}`;
process.env.STORAGE_DRIVER = process.env.STORAGE_DRIVER || 'local';
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || path.join(USER_DATA, 'storage');
// Pocket TTS is the sole voice engine (v1.2.0) — it is the exe's default.
process.env.VOICE_PROVIDER = process.env.VOICE_PROVIDER || 'pocket';
// Local engine endpoint (the offline engine service below manages the
// process; explicit env vars always win).
process.env.POCKET_BASE_URL = process.env.POCKET_BASE_URL || `http://127.0.0.1:${process.env.POCKET_PORT || '8010'}`;
// Offline release: never let a model download attempt hang generation.
process.env.HF_HUB_OFFLINE = process.env.HF_HUB_OFFLINE || '1';
if (FFMPEG) process.env.VOCLONE_FFMPEG_PATH = process.env.VOCLONE_FFMPEG_PATH || FFMPEG;
if (FFPROBE) process.env.VOCLONE_FFPROBE_PATH = process.env.VOCLONE_FFPROBE_PATH || FFPROBE;
if (ENGINE) process.env.PRISMA_QUERY_ENGINE_LIBRARY = process.env.PRISMA_QUERY_ENGINE_LIBRARY || ENGINE;
process.env.NEXT_TELEMETRY_DISABLED = '1';

console.log(`VoxClone Studio v${VERSION} (portable build ${STAMP})`);
console.log(`  data dir: ${USER_DATA}`);
console.log(`  URL:      http://localhost:${PORT}`);

// ------------------------------------------------------------ open a browser
function openBrowserWhenReady(attempt) {
  if (attempt > 80) return; // give up after ~2 minutes
  const req = http.get({ host: '127.0.0.1', port: Number(PORT), path: '/', timeout: 1200 }, (res) => {
    res.resume();
    // "start" on Windows opens the default browser; detach so it survives.
    spawn('cmd', ['/c', 'start', '', `http://localhost:${PORT}`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => setTimeout(() => openBrowserWhenReady(attempt + 1), 1500));
}
if (process.env.VOXCLONE_OPEN_BROWSER !== '0') {
  setTimeout(() => openBrowserWhenReady(0), 1500);
}

// server.js is patched to chdir into a real directory (pkg's snapshot is
// virtual); point it at the writable user-data dir.
process.env.VOCLONE_APP_DIR = process.env.VOCLONE_APP_DIR || USER_DATA;

// ------------------------------------------------- first-run DB bootstrap
// A fresh install has no data: copy the bundled empty-schema DB into the
// user-data dir. A non-empty (or user-provided) database is left untouched.
// Bootstrap only applies to the bundled SQLite layout. A user-provided
// DATABASE_URL with another scheme (e.g. Postgres) is used as-is and must
// not be overwritten or probed as a local file.
const DB_FILE = process.env.DATABASE_URL?.startsWith('file:')
  ? process.env.DATABASE_URL.replace(/^file:/, '')
  : null;
function needsDatabaseBootstrap() {
  try {
    return fs.statSync(DB_FILE).size === 0;
  } catch {
    return true; // missing entirely
  }
}
if (DB_FILE && needsDatabaseBootstrap()) {
  try {
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(DB_FILE + suffix, { force: true });
    }
    fs.copyFileSync(path.join(__dirname, 'bootstrap.db'), DB_FILE);
    console.log('  database initialized');
  } catch (err) {
    console.error(`database bootstrap failed: ${err.message}`);
    process.exit(1);
  }
}

// ------------------------------------------------- schema sync on upgrade
// A profile database from an older release is kept as-is (user data is never
// touched), but tables/columns/indexes introduced since then are added in
// place so the app never hits "table does not exist" after an upgrade.
// Additive only — renames/type changes would need a real migration.
function syncDatabaseSchema() {
  if (!DB_FILE || !fs.existsSync(DB_FILE)) return;
  try {
    const { DatabaseSync } = require('node:sqlite');
    // node:sqlite uses native file IO: it cannot open files inside the pkg
    // snapshot, so materialize the bundled schema DB into the runtime dir
    // first (the same trick the first-run bootstrap copy uses).
    const bootPath = path.join(RUNTIME, 'bootstrap-schema.db');
    fs.copyFileSync(path.join(__dirname, 'bootstrap.db'), bootPath);
    const db = new DatabaseSync(DB_FILE);
    const boot = new DatabaseSync(bootPath);
    const tablesSql = "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != '_prisma_migrations'";
    const existing = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name));
    let created = 0;
    let added = 0;
    let idx = 0;
    for (const t of boot.prepare(tablesSql).all()) {
      if (!existing.has(t.name) && t.sql) {
        db.exec(t.sql);
        created += 1;
      }
    }
    for (const t of boot.prepare(tablesSql).all()) {
      if (!existing.has(t.name)) continue;
      const bootCols = boot.prepare(`PRAGMA table_info("${t.name}")`).all();
      const userCols = new Set(db.prepare(`PRAGMA table_info("${t.name}")`).all().map((c) => c.name));
      for (const c of bootCols) {
        if (userCols.has(c.name)) continue;
        const parts = [`ALTER TABLE "${t.name}" ADD COLUMN "${c.name}" ${c.type}`];
        if (c.dflt_value !== null) parts.push(`DEFAULT ${c.dflt_value}`);
        if (c.notnull && c.dflt_value !== null) parts.push('NOT NULL');
        db.exec(parts.join(' '));
        added += 1;
      }
    }
    const idxNames = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name));
    for (const ix of boot.prepare("SELECT name, sql, tbl_name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").all()) {
      if (idxNames.has(ix.name)) continue;
      if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(ix.tbl_name)) continue;
      try {
        db.exec(ix.sql);
        idx += 1;
      } catch {
        /* index is an optimization — never fail the launch over it */
      }
    }
    db.close();
    boot.close();
    if (created || added || idx) {
      console.log(`  database schema updated (${created} tables, ${added} columns, ${idx} indexes)`);
    }
  } catch (err) {
    console.warn(`database schema sync skipped (${err.message}) — continuing.`);
  }
}
syncDatabaseSchema();

// --------------------------------------------------------- local engines
// Start the bundled voice engine before the web app so the UI's engine
// detection finds it as soon as it comes up. If anything fails, the app
// still starts and reports the engine as unavailable — generation reports
// engines unavailable rather than failing to boot.
if (engineServices && process.env.VOXCLONE_START_ENGINES !== '0') {
  engineServices.startAllEngines();
}

// --------------------------------------------------------------- start the app
require('./server.js');
