#!/usr/bin/env node
/**
 * scripts/stage-installer.mjs
 *
 * Stages all components for both VoxClone installer variants:
 *   1. Full Offline — bundles everything, no internet needed
 *   2. Web Installer — bundles the app + downloads large deps on first run
 *
 * Output: release/staging/{offline,web}/
 *
 * v1.1.0 staging strategy (light): the big payloads are NOT copied. The
 * staging directory contains the application exe, small server scripts,
 * metadata, and DIRECTORY JUNCTIONS to the canonical engine payloads on the
 * build machine (Python runtime, engine venvs, HF model snapshots). NSIS
 * dereferences junctions/symlinks at compile time, so the installers carry
 * full real files without ever duplicating multi-GB payloads on disk.
 *
 * Canonical build-machine payloads:
 *   Python runtime     %LOCALAPPDATA%\Programs\Python\Python311
 *   Pocket engine      C:\AI\pocket\pocket-venv  (venv; server.py from repo)
 *   HF model cache     %USERPROFILE%\.cache\huggingface\hub (pocket)
 *
 * Chatterbox/OBI are no longer part of VoxClone (v1.2.0 consolidation): the
 * installers neither require nor stage them. Any standalone installs on the
 * build machine are irrelevant here and are never read.
 *
 * Usage: node scripts/stage-installer.mjs
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, cpSync, writeFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const root = resolve(dirname(__filename), '..');
const releaseDir = join(root, 'release');
const offlineStage = join(releaseDir, 'staging', 'offline');
const webStage = join(releaseDir, 'staging', 'web');
const distDir = join(root, 'dist');
const selfhostedDir = join(root, 'selfhosted');

// ─── Helpers ────────────────────────────────────────────────────────
function log(msg) { console.log(`  ${msg}`); }
function fail(msg) { console.error(`❌ ${msg}`); process.exit(1); }
function sizeStr(bytes) {
  if (bytes > 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes > 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e3).toFixed(1)} KB`;
}

/** Create a directory junction (no admin required). Idempotent. */
function junction(linkDir, targetDir) {
  if (!existsSync(targetDir)) fail(`Junction target missing: ${targetDir}`);
  if (existsSync(linkDir)) {
    // Already staged — verify it resolves, then keep it.
    if (existsSync(join(linkDir, '.'))) return;
    rmSync(linkDir, { recursive: true, force: true });
  }
  mkdirSync(dirname(linkDir), { recursive: true });
  execSync(`cmd /c mklink /J "${linkDir}" "${targetDir}"`, { stdio: 'pipe' });
  log(`junction: ${linkDir.replace(offlineStage + '\\', '')} -> ${targetDir}`);
}

// ─── Load version lock ──────────────────────────────────────────────
console.log('\n📦 VoxClone Installer Staging\n');
const versionLock = JSON.parse(readFileSync(join(releaseDir, 'version-lock.json'), 'utf8'));
const version = versionLock.voxclone.version;
log(`Version: ${version}`);

// Versioned exe first (v1.1.0+ build output), fall back to the legacy name.
const versionedExe = join(distDir, `VoxCloneStudio-${version}.exe`);
const legacyExe = join(distDir, 'VoxCloneStudio.exe');
const exePath = existsSync(versionedExe) ? versionedExe : legacyExe;
if (!existsSync(exePath)) fail(`VoxCloneStudio exe not found (${versionedExe}). Run "npm run build:exe" first.`);
const exeSize = statSync(exePath).size;
log(`VoxCloneStudio exe: ${exePath} (${sizeStr(exeSize)})`);

// ─── Canonical payload locations ────────────────────────────────────
const pythonHome = join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311');
const pocketVenv = 'C:\\AI\\pocket\\pocket-venv';
const hfHub = join(process.env.USERPROFILE || '', '.cache', 'huggingface', 'hub');
const hfRepos = [
  'models--kyutai--pocket-tts',
  'models--kyutai--pocket-tts-without-voice-cloning',
];

// ─── Verify prerequisites ───────────────────────────────────────────
console.log('\n🔍 Verifying payload prerequisites...');
const checks = [
  ['Python 3.11 runtime', join(pythonHome, 'python.exe')],
  ['Pocket venv', join(pocketVenv, 'Scripts', 'python.exe')],
  ['Pocket server (repo)', join(selfhostedDir, 'pocket', 'server.py')],
  ...hfRepos.map((r) => [`HF model: ${r}`, join(hfHub, r)]),
];
for (const [name, p] of checks) {
  log(`${existsSync(p) ? '✅' : '❌'} ${name}`);
  if (!existsSync(p)) fail(`Missing prerequisite: ${p}`);
}

// ─── STAGE 1: Full Offline ─────────────────────────────────────────
console.log('\n═══════════════════════════════════════════');
console.log('📦 Staging Full Offline Installer');
console.log('═══════════════════════════════════════════\n');

rmSync(offlineStage, { recursive: true, force: true });
mkdirSync(offlineStage, { recursive: true });

log('Copying VoxClone.exe...');
cpSync(exePath, join(offlineStage, 'VoxClone.exe'));

log('Junctioning runtime payloads (no multi-GB copies)...');
junction(join(offlineStage, 'runtime', 'python'), pythonHome);

const offlinePocket = join(offlineStage, 'runtime', 'pocket');
mkdirSync(offlinePocket, { recursive: true });
cpSync(join(selfhostedDir, 'pocket', 'server.py'), join(offlinePocket, 'server.py'));
junction(join(offlinePocket, 'venv'), pocketVenv);

log('Junctioning HF model snapshots (pocket)...');
const offlineHub = join(offlineStage, 'models', 'hf', 'hub');
for (const repo of hfRepos) {
  junction(join(offlineHub, repo), join(hfHub, repo));
}

writeFileSync(join(offlineStage, 'install-metadata.json'), JSON.stringify({
  variant: 'full-offline',
  version,
  buildDate: versionLock.voxclone.buildDate,
  commit: versionLock.voxclone.commit,
  components: {
    voxclone: { version, size: sizeStr(exeSize) },
    python: { version: versionLock.runtime.python.version, bundled: true },
    pocket: { version: versionLock.pocket?.version || '3.0.2', bundled: true },
    ffmpeg: { version: versionLock.runtime.ffmpeg.version, bundledInExe: true },
    ollama: { optional: true, bundled: false },
  },
  installDir: 'C:\\Program Files\\VoxClone',
  userDataDir: '%LOCALAPPDATA%\\VoxCloneStudio',
}, null, 2));
log('install-metadata.json written');

// ─── STAGE 2: Web Installer ────────────────────────────────────────
console.log('\n═══════════════════════════════════════════');
console.log('🌐 Staging Web Installer');
console.log('═══════════════════════════════════════════\n');

rmSync(webStage, { recursive: true, force: true });
mkdirSync(webStage, { recursive: true });

log('Copying VoxClone.exe...');
cpSync(exePath, join(webStage, 'VoxClone.exe'));

const webPocket = join(webStage, 'runtime', 'pocket');
mkdirSync(webPocket, { recursive: true });
cpSync(join(selfhostedDir, 'pocket', 'server.py'), join(webPocket, 'server.py'));

writeFileSync(join(webStage, 'download-manifest.json'), JSON.stringify({
  version,
  downloads: [
    { id: 'pocket-deps', name: 'Pocket TTS Dependencies (pocket-tts + torch CPU)',
      command: 'runtime\\python\\python.exe -m pip install "pocket-tts==3.0.2"',
      size: '~0.6 GB', required: true },
    { id: 'pocket-model', name: 'Pocket TTS Models (~0.4 GB)', size: '~0.4 GB', required: true,
      note: 'downloaded into the HF hub cache on first synthesis (internet required once)' },
    { id: 'ollama', name: 'Ollama (Optional — Intelligent Director)', required: false },
  ],
}, null, 2));

writeFileSync(join(webStage, 'first-run-setup.bat'),
  `@echo off\r\n` +
  `echo VoxClone first-run setup\r\n` +
  `echo Downloads engine dependencies once (internet required for this step):\r\n` +
  `echo   - Pocket TTS deps ~0.6 GB + models ~0.4 GB\r\n` +
  `echo.\r\n` +
  `pause\r\n` +
  `start "" "%~dp0VoxClone.exe"\r\n`);

console.log('\n═══════════════════════════════════════════');
console.log('📊 Staging Summary');
console.log('═══════════════════════════════════════════\n');
log(`VoxClone version:     ${version}`);
log(`Full Offline staging: ${offlineStage} (exe + junctions)`);
log(`Web Installer staging: ${webStage}`);
log(`\nNext step: node scripts/build-installers.mjs\n`);
