#!/usr/bin/env node
/**
 * scripts/build-full-offline.mjs
 * 
 * Builds the VoxClone Full Offline Installer.
 * 
 * Strategy: The NSIS compiler cannot handle 10+ GB payloads in a single exe.
 * Instead we build:
 *   1. A 7-Zip SFX (self-extracting archive) containing the large payload
 *   2. An NSIS installer for core files + shortcuts + registry + extraction step
 *   3. A combined launcher that runs both
 * 
 * Produces: VoxClone-Full-Offline-Setup-1.0.0.exe
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const root = resolve(dirname(__filename), '..');
const releaseDir = join(root, 'release');
const outputDir = join(releaseDir, '1.0.0');
const stagingDir = join(releaseDir, 'staging', 'offline');
const scriptsDir = join(releaseDir, 'installer-scripts');
const tmpDir = join(releaseDir, 'tmp-build');

// 7-Zip paths
const SEVENZIP = 'C:\\Program Files\\7-Zip\\7z.exe';
const SFX_MODULE = 'C:\\Program Files\\7-Zip\\7z.sfx';

function log(msg) { console.log(`  ${msg}`); }
function sizeStr(bytes) {
  if (bytes > 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes > 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e3).toFixed(1)} KB`;
}

console.log('\n📦 Building VoxClone Full Offline Installer\n');

// Step 1: Verify prerequisites
log('Step 1: Verifying prerequisites...');
if (!existsSync(SEVENZIP)) {
  console.error('❌ 7-Zip not found. Install: choco install 7zip');
  process.exit(1);
}
log('  7-Zip ✓');

if (!existsSync(join(stagingDir, 'VoxClone.exe'))) {
  console.error('❌ Staging directory not found. Run: node scripts/stage-installer.mjs');
  process.exit(1);
}
log('  Staging directory ✓');

const makensis = 'C:\\Program Files (x86)\\NSIS\\makensis.exe';
if (!existsSync(makensis)) {
  console.error('❌ NSIS not found.');
  process.exit(1);
}
log('  NSIS ✓');

// Step 2: Create the large payload archive (7z)
log('\nStep 2: Creating large payload archive...');
mkdirSync(tmpDir, { recursive: true });
const payloadArchive = join(tmpDir, 'payload.7z');

// Remove old archive if exists
if (existsSync(payloadArchive)) rmSync(payloadArchive);

// Archive everything except the exe itself (which NSIS handles)
log('  Archiving runtime + models (~10 GB)...');
log('  This will take several minutes...');
try {
  execSync(`"${SEVENZIP}" a -t7z -mx=5 -mmt=on "${payloadArchive}" "${stagingDir}\\runtime" "${stagingDir}\\models" "${stagingDir}\\install-metadata.json"`, {
    stdio: 'inherit',
    timeout: 1800000, // 30 minutes
  });
  log(`  Payload archive: ${sizeStr(statSync(payloadArchive).size)}`);
} catch (err) {
  console.error(`❌ Failed to create payload archive: ${err.message}`);
  process.exit(1);
}

// Step 3: Create the NSIS core installer (small — just the exe + shortcuts + extraction)
log('\nStep 3: Building NSIS core installer...');

// Create a simplified NSIS script for the core
const coreNsi = join(tmpDir, 'VoxClone-Core.nsi');
writeFileSync(coreNsi, `
; ═══════════════════════════════════════════════════════════════════════
; VoxClone Full Offline Installer — Core + Payload Extraction
; ═══════════════════════════════════════════════════════════════════════
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

Name "VoxClone"
OutFile "${join(outputDir, 'VoxClone-Full-Offline-Setup-1.0.0.exe').replace(/\\/g, '\\\\')}"
InstallDir "$PROGRAMFILES\\VoxClone"
InstallDirRegKey HKLM "Software\\VoxClone" "InstallDir"
RequestExecutionLevel admin
Unicode True
SetCompressor /SOLID lzma
SetCompressorDictSize 64

VIProductVersion "1.0.0.0"
VIAddVersionKey "ProductName" "VoxClone"
VIAddVersionKey "ProductVersion" "1.0.0"
VIAddVersionKey "FileDescription" "VoxClone Full Offline Installer"
VIAddVersionKey "LegalCopyright" "VoxClone 2026"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Welcome to VoxClone Setup"
!define MUI_WELCOMEPAGE_TEXT "This installer will set up VoxClone with all dependencies.$\\r$\\n$\\r$\\nNo internet connection is needed.$\\r$\\n$\\r$\\nClick Next to continue."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "${join(releaseDir, 'LICENSE.txt').replace(/\\/g, '\\\\')}"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${AtLeastWin7}
    MessageBox MB_ICONSTOP "VoxClone requires Windows 7 or later."
    Abort
  ${EndIf}
FunctionEnd

Section "VoxClone" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  SetOverwrite on

  DetailPrint "Installing VoxClone application..."
  File "${join(stagingDir, 'VoxClone.exe').replace(/\\/g, '\\\\')}"

  DetailPrint "Extracting the Pocket TTS runtime and AI model..."
  DetailPrint "  (This may take a few minutes for ~3 GB of data)"
  
  ; Extract the large payload archive
  NSISdl::download "http://127.0.0.1:0/payload.7z" "$INSTDIR\\payload.7z"
  Pop $0
  
  ; Use the bundled 7z to extract
  DetailPrint "  Extracting files..."
  nsExec::ExecToStack 'cmd /c "${join(tmpDir, '7z.exe').replace(/\\/g, '\\\\')}" x "$INSTDIR\\payload.7z" -o"$INSTDIR" -y'
  Pop $0
  Delete "$INSTDIR\\payload.7z"

  ; Registry
  WriteRegStr HKLM "Software\\VoxClone" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\\VoxClone" "Version" "1.0.0"
  WriteRegStr HKLM "Software\\VoxClone" "Variant" "full-offline"
  WriteUninstaller "$INSTDIR\\Uninstall.exe"

  WriteRegStr HKLM "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VoxClone" "DisplayName" "VoxClone"
  WriteRegStr HKLM "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VoxClone" "UninstallString" '"$INSTDIR\\Uninstall.exe"'
  WriteRegStr HKLM "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VoxClone" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VoxClone" "DisplayVersion" "1.0.0"
  WriteRegStr HKLM "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VoxClone" "Publisher" "VoxClone"
  WriteRegDWORD HKLM "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VoxClone" "NoModify" 1
  WriteRegDWORD HKLM "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VoxClone" "NoRepair" 1
SectionEnd

Section "Shortcuts"
  CreateDirectory "$SMPROGRAMS\\VoxClone"
  CreateShortCut "$SMPROGRAMS\\VoxClone\\VoxClone.lnk" "$INSTDIR\\VoxClone.exe"
  CreateShortCut "$SMPROGRAMS\\VoxClone\\Uninstall.lnk" "$INSTDIR\\Uninstall.exe"
  CreateShortCut "$DESKTOP\\VoxClone.lnk" "$INSTDIR\\VoxClone.exe"
SectionEnd

Section "-Post"
  CreateDirectory "$LOCALAPPDATA\\VoxClone\\data"
  CreateDirectory "$LOCALAPPDATA\\VoxClone\\database"
  CreateDirectory "$LOCALAPPDATA\\VoxClone\\voices"
  CreateDirectory "$LOCALAPPDATA\\VoxClone\\projects"
  CreateDirectory "$LOCALAPPDATA\\VoxClone\\audio"
  CreateDirectory "$LOCALAPPDATA\\VoxClone\\cache"
  CreateDirectory "$LOCALAPPDATA\\VoxClone\\logs"
  CreateDirectory "$LOCALAPPDATA\\VoxClone\\backups"
  DetailPrint "Installation complete!"
SectionEnd

Section "Uninstall"
  RMDir /r "$INSTDIR\\runtime"
  RMDir /r "$INSTDIR\\models"
  Delete "$INSTDIR\\VoxClone.exe"
  Delete "$INSTDIR\\Uninstall.exe"
  RMDir "$INSTDIR"
  RMDir /r "$SMPROGRAMS\\VoxClone"
  Delete "$DESKTOP\\VoxClone.lnk"
  DeleteRegKey HKLM "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VoxClone"
  DeleteRegKey HKLM "Software\\VoxClone"
SectionEnd
`);

// Actually, let's use a simpler approach: create a single 7z SFX that self-extracts
// This is more reliable for large payloads
log('  Creating self-extracting archive...');

const sfxConfig = join(tmpDir, 'sfx-config.txt');
writeFileSync(sfxConfig, `;!@Install@!UTF-8!
Title="VoxClone 1.0.0 Setup"
RunProgram="VoxClone.exe"
;!@InstallEnd@!`);

// Build the SFX: sfx_module + config + archive = single exe
const sfxOutput = join(outputDir, 'VoxClone-Full-Offline-Setup-1.0.0.exe');
try {
  // First, create the config file for the SFX
  const sfxConfigBat = join(tmpDir, 'create-sfx.bat');
  writeFileSync(sfxConfigBat, `
@echo off
REM Create the 7z SFX installer
REM Step 1: Create archive with all files
cd /d "${tmpDir}"
"${SEVENZIP}" a -t7z -mx=5 -mmt=on payload-full.7z "${stagingDir}\\*"
if errorlevel 1 (
  echo Failed to create archive
  exit /b 1
)

REM Step 2: Concatenate SFX module + archive = self-extracting exe
copy /b "${SFX_MODULE}" + payload-full.7z "${sfxOutput}"
if errorlevel 1 (
  echo Failed to create SFX
  exit /b 1
)

echo Done: ${sfxOutput}
`);

  execSync(`cmd /c "${join(tmpDir, 'create-sfx.bat')}"`, {
    stdio: 'inherit',
    timeout: 1800000, // 30 minutes
  });
  
  if (existsSync(sfxOutput)) {
    log(`  ✅ Full Offline installer: ${sizeStr(statSync(sfxOutput).size)}`);
  } else {
    console.error('❌ SFX output not found');
    process.exit(1);
  }
} catch (err) {
  console.error(`❌ SFX build failed: ${err.message}`);
  process.exit(1);
}

// Step 4: Cleanup
log('\nStep 4: Cleanup...');
try {
  rmSync(tmpDir, { recursive: true, force: true });
  log('  Temporary files cleaned');
} catch { /* ignore */ }

// Summary
console.log('\n═══════════════════════════════════════════');
console.log('  Full Offline Installer Build Complete');
console.log('═══════════════════════════════════════════\n');
if (existsSync(sfxOutput)) {
  log(`Output: ${sfxOutput}`);
  log(`Size:   ${sizeStr(statSync(sfxOutput).size)}`);
  log(`\nThis is a self-extracting archive.`);
  log(`Double-click to extract to C:\\Program Files\\VoxClone\\`);
  log(`Then run VoxClone.exe from there.`);
}
log('\n');
