#!/usr/bin/env node
/**
 * scripts/build-installers.mjs
 * 
 * Builds both VoxClone Windows installers:
 *   1. VoxClone-Full-Offline-Setup-1.0.0.exe
 *   2. VoxClone-Web-Installer-1.0.0.exe
 * 
 * Prerequisites:
 *   - npm run build:exe (produces dist/VoxCloneStudio.exe)
 *   - NSIS installed (makensis on PATH or at standard location)
 * 
 * Usage: node scripts/build-installers.mjs
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const __filename = fileURLToPath(import.meta.url);
const root = resolve(dirname(__filename), '..');
const releaseDir = join(root, 'release');
const scriptsDir = join(releaseDir, 'installer-scripts');

// Version-driven: read the version lock so output dir and filenames always
// match the staged release (v1.1.0 → release/1.1.0/…).
const versionLock = JSON.parse(readFileSync(join(releaseDir, 'version-lock.json'), 'utf8'));
const VERSION = versionLock.voxclone.version;
const outputDir = join(releaseDir, VERSION);

// ─── Helpers ────────────────────────────────────────────────────────
function log(msg) { console.log(`  ${msg}`); }
function logSection(title) {
  console.log(`\n${'═'.repeat(50)}`);
  console.log(`  ${title}`);
  console.log(`${'═'.repeat(50)}\n`);
}
function sizeStr(bytes) {
  if (bytes > 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes > 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e3).toFixed(1)} KB`;
}
function sha256(filePath) {
  // Stream the file — readFileSync hits the 2 GiB buffer limit on the
  // multi-GB Full Offline SFX.
  return execSync(`powershell -NoProfile -Command "(Get-FileHash -LiteralPath '${filePath.replace(/'/g, "''")}' -Algorithm SHA256).Hash.ToLower()"`, {
    encoding: 'utf8',
    timeout: 600000,
  }).trim();
}
function findMakensis() {
  // Try PATH first
  try {
    execSync('makensis //VERSION', { stdio: 'pipe' });
    return 'makensis';
  } catch { /* not on PATH */ }
  
  // Try standard install locations
  const candidates = [
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe',
    join(process.env.LOCALAPPDATA || '', 'NSIS', 'makensis.exe'),
  ];
  
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  
  return null;
}

// ─── Main Build ─────────────────────────────────────────────────────
logSection('VoxClone Installer Build');

// Step 1: Verify prerequisites
log('Step 1: Verifying prerequisites...');
const exePath = existsSync(join(root, 'dist', `VoxCloneStudio-${VERSION}.exe`))
  ? join(root, 'dist', `VoxCloneStudio-${VERSION}.exe`)
  : join(root, 'dist', 'VoxCloneStudio.exe');
if (!existsSync(exePath)) {
  console.error(`❌ VoxCloneStudio exe not found. Run "npm run build:exe" first.`);
  process.exit(1);
}
log(`  VoxCloneStudio exe (${VERSION}): ${sizeStr(statSync(exePath).size)} ✓`);

const makensis = findMakensis();
if (!makensis) {
  console.error('❌ NSIS (makensis) not found.');
  console.error('   Install NSIS: https://nsis.sourceforge.io/Download');
  console.error('   Or: choco install nsis');
  process.exit(1);
}
log(`  NSIS: ${makensis} ✓`);

const offlineStage = join(releaseDir, 'staging', 'offline');
const webStage = join(releaseDir, 'staging', 'web');
if (!existsSync(offlineStage) || !existsSync(webStage)) {
  log('  Staging directories not found. Running staging...');
  execSync('node scripts/stage-installer.mjs', { cwd: root, stdio: 'inherit' });
}

// Step 2: Run staging if needed
log('\nStep 2: Staging components...');
if (!existsSync(join(offlineStage, 'VoxClone.exe'))) {
  execSync('node scripts/stage-installer.mjs', { cwd: root, stdio: 'inherit' });
}
log('  Staging complete ✓');

// Step 3: Create output directory
log('\nStep 3: Creating output directory...');
mkdirSync(outputDir, { recursive: true });
log(`  ${outputDir} ✓`);

// Step 4: Build Full Offline Installer
// NOTE: 32-bit NSIS hard-fails on multi-GB payloads ("Internal compiler error
// #12345: error mmapping file" at its ~2 GB data-block limit), so the
// full-offline installer is a 7-Zip SFX — the same proven approach as release
// 1.0.0. Single-step `-sfx` writes only the final exe (no archive+copy double
// storage). 7-Zip dereferences the staging directory junctions.
logSection('Building Full Offline Installer');
const SEVENZIP = 'C:\\Program Files\\7-Zip\\7z.exe';
const offlineOut = join(outputDir, `VoxClone-Full-Offline-Setup-${VERSION}.exe`);

if (!existsSync(SEVENZIP)) {
  console.error(`❌ 7-Zip not found: ${SEVENZIP}`);
  process.exit(1);
}

if (existsSync(offlineOut)) {
  log(`  Already built, skipping: ${offlineOut}`);
} else {
  log('Building 7-Zip SFX Full Offline installer...');
  log(`  Payload: ${offlineStage} (runtime + models + metadata)`);
  log(`  Output: ${offlineOut}`);
  log('  (This may take 20-40 minutes due to the ~9 GB payload...)');

  try {
    execSync(`"${SEVENZIP}" a -t7z -mx=5 -mmt=on -sfx "${offlineOut}" "${join(offlineStage, '*')}"`, {
      cwd: root,
      stdio: 'inherit',
      timeout: 7200000, // 2 hours — the ~9 GB SFX compression has been observed to exceed 60 min under load
    });
    log(`\n  ✅ Full Offline installer built: ${offlineOut}`);
    log(`  Size: ${sizeStr(statSync(offlineOut).size)}`);
  } catch (err) {
    console.error(`\n❌ Full Offline installer build failed: ${err.message}`);
    process.exit(1);
  }
}

// Step 5: Build Web Installer
logSection('Building Web Installer');
const webNsi = join(scriptsDir, 'VoxClone-WebInstaller.nsi');
const webOut = join(outputDir, `VoxClone-Web-Installer-${VERSION}.exe`);

if (!existsSync(webNsi)) {
  console.error(`❌ NSIS script not found: ${webNsi}`);
  process.exit(1);
}

if (existsSync(webOut)) {
  log(`  Already built, skipping: ${webOut}`);
} else {
  log('Compiling NSIS Web Installer...');
  log(`  Script: ${webNsi}`);
  log(`  Output: ${webOut}`);

  try {
    execSync(`"${makensis}" "${webNsi}"`, {
      cwd: scriptsDir,
      stdio: 'inherit',
      timeout: 5400000, // 90 minutes — the 541 MB payload LZMA compile took ~46 min in practice; 45 min caused a false ETIMEDOUT (orphaned makensis kept writing after the kill)
    });
    log(`\n  ✅ Web Installer built: ${webOut}`);
    log(`  Size: ${sizeStr(statSync(webOut).size)}`);
  } catch (err) {
    console.error(`\n❌ Web Installer build failed: ${err.message}`);
    process.exit(1);
  }
}

// Step 6: Generate checksums
logSection('Generating Checksums');
const sums = [];
for (const f of readdirSync(outputDir)) {
  const fp = join(outputDir, f);
  if (f.endsWith('.exe')) {
    const hash = sha256(fp);
    sums.push(`${hash}  ${f}`);
    log(`  ${f}: ${hash.slice(0, 16)}...`);
  }
}
writeFileSync(join(outputDir, 'SHA256SUMS.txt'), sums.join('\n') + '\n');
log('  SHA256SUMS.txt ✓');

// Step 7: Create release manifest
logSection('Creating Release Manifest');

const manifest = {
  version: VERSION,
  buildDate: new Date().toISOString(),
  commit: versionLock.voxclone.commit,
  installers: {},
  components: versionLock,
};

if (existsSync(offlineOut)) {
  manifest.installers.fullOffline = {
    file: `VoxClone-Full-Offline-Setup-${VERSION}.exe`,
    size: statSync(offlineOut).size,
    sizeFormatted: sizeStr(statSync(offlineOut).size),
    sha256: sha256(offlineOut),
    type: '7-Zip SFX self-extracting archive (fully offline)',
    requiresInternet: false,
  };
}
if (existsSync(webOut)) {
  manifest.installers.webInstaller = {
    file: `VoxClone-Web-Installer-${VERSION}.exe`,
    size: statSync(webOut).size,
    sizeFormatted: sizeStr(statSync(webOut).size),
    sha256: sha256(webOut),
    type: 'NSIS Installer (downloads engines on install)',
    requiresInternet: true,
  };
}

writeFileSync(join(outputDir, 'release-manifest.json'), JSON.stringify(manifest, null, 2));
log('  release-manifest.json ✓');

// Step 8: Create README
log('\nStep 8: Creating README...');
writeFileSync(join(outputDir, 'README-INSTALL.txt'),
`VoxClone Studio ${VERSION} — Installation Guide
=====================================

VoxClone Studio — Consented AI Voice Cloning

Two installer variants are provided:

1. VoxClone-Full-Offline-Setup-${VERSION}.exe
   - Works completely offline after transfer
   - Bundles ALL dependencies: Python 3.11, the Pocket TTS
     engine and voice models (~3 GB installed)
   - No internet needed before or after installation
   - Installs to C:\\Program Files\\VoxClone (admin)
   - User data: %LOCALAPPDATA%\\VoxCloneStudio

2. VoxClone-Web-Installer-${VERSION}.exe
   - Installs the application immediately
   - Downloads engine dependencies during installation (~1 GB)
   - Requires internet during first install only

Installation (Either Variant):
  1. Double-click the installer
  2. Follow the wizard
  3. Launch VoxClone from the Start Menu or Desktop

First Run:
  - The local runtime initializes automatically (database, storage)
  - Register a local account (email + password)
  - Engine availability is shown in Diagnostics — the full offline
    build reports Pocket TTS ready
  - Create a voice profile, confirm consent, and generate

Requirements:
  - Windows 7 or later (64-bit)
  - ~5 GB free disk space
  - 4 GB RAM recommended (the Pocket engine runs in ~2 GB)

Uninstall:
  Control Panel > Programs > VoxClone > Uninstall
  (User data is preserved by default)
`);
log('  README-INSTALL.txt ✓');

// ─── FINAL SUMMARY ────────────────────────────────────────────────
logSection('Build Complete');
log('Release artifacts:');
log(`  ${outputDir}/`);

for (const f of readdirSync(outputDir)) {
  const fp = join(outputDir, f);
  log(`    ${f}  (${sizeStr(statSync(fp).size)})`);
}

log('\nFiles created:');
log(`  VoxClone-Full-Offline-Setup-${VERSION}.exe`);
log(`  VoxClone-Web-Installer-${VERSION}.exe`);
log(`  SHA256SUMS.txt`);
log(`  release-manifest.json`);
log(`  README-INSTALL.txt`);
log('\n✅ Build complete!\n');
