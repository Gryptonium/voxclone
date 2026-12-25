/**
 * Packaging defaults — pins the shipped exe's environment so the packaged
 * product cannot regress to a removed or unauthorized default engine.
 *
 * v1.2.0 Pocket-only consolidation: Pocket TTS is the sole voice engine.
 * Chatterbox and OBI are removed from the VoxClone runtime; neither the
 * standalone build environment (scripts/package-exe.mjs), the exe's runtime
 * fallback (scripts/exe-entry.template.cjs), nor the offline engine services
 * (scripts/exe-engine-services.cjs) may reference or launch them.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
// release/ is generated locally and is not part of the public repository.
const hasReleaseFiles = existsSync(path.join(root, 'release/THIRD-PARTY-LICENSES.txt'));

function readRepoFile(rel: string): string {
  return readFileSync(path.join(root, rel), 'utf8');
}

function envDefaultOf(source: string, name: string): string {
  // Covers both default styles used by the packaging scripts:
  //   NAME: 'x'                                        (build env objects)
  //   process.env.NAME = process.env.NAME || 'x';      (runtime fallbacks)
  const patterns = [
    new RegExp(`${name}:\\s*['"]([^'"]+)['"]`),
    new RegExp(
      `process\\.env\\.${name}\\s*=\\s*process\\.env\\.${name}\\s*\\|\\|\\s*['"]([^'"]+)['"]`,
    ),
  ];
  for (const re of patterns) {
    const m = source.match(re);
    if (m) return m[1];
  }
  throw new Error(`Could not find default for ${name}`);
}

describe('packaging defaults (shipped exe)', () => {
  it('the standalone build environment defaults VOICE_PROVIDER to pocket', () => {
    const src = readRepoFile('scripts/package-exe.mjs');
    expect(envDefaultOf(src, 'VOICE_PROVIDER')).toBe('pocket');
    expect(src).not.toMatch(/VOICE_PROVIDER:\s*['"](chatterbox|obi)['"]/);
  });

  it("the exe runtime fallback resolves VOICE_PROVIDER to 'pocket' when no engine is specified", () => {
    const src = readRepoFile('scripts/exe-entry.template.cjs');
    expect(envDefaultOf(src, 'VOICE_PROVIDER')).toBe('pocket');
    expect(src).not.toMatch(/VOICE_PROVIDER\s*=\s*process\.env\.VOICE_PROVIDER\s*\|\|\s*['"](chatterbox|obi)['"]/);
  });

  it('the exe bootstrap never sets a Chatterbox endpoint or launches a Chatterbox engine', () => {
    const entry = readRepoFile('scripts/exe-entry.template.cjs');
    expect(entry).not.toMatch(/CHATTERBOX_BASE_URL/);
    const services = readRepoFile('scripts/exe-engine-services.cjs');
    expect(services).not.toMatch(/chatterbox/i);
    expect(services).not.toMatch(/8001/);
  });

  it('the packaged exe bundles no Chatterbox server payload', () => {
    const packer = readRepoFile('scripts/package-exe.mjs');
    expect(packer).not.toMatch(/VOCLONE_CHATTERBOX_SERVER/);
    expect(packer).not.toMatch(/runtime['"]?,\s*['"]chatterbox/);
  });

  it.skipIf(!hasReleaseFiles)('the installers stage no Chatterbox runtime, models, or downloads', () => {
    // Assert on concrete payload identifiers (dirs, junctions, HF repos,
    // NSIS sections), not doc comments that may mention the removal.
    const stage = readRepoFile('scripts/stage-installer.mjs');
    expect(stage).not.toMatch(/chatterboxDir|chatterbox-env|models--ResembleAI|runtime.*chatterbox/i);
    expect(stage).not.toMatch(/C:\\\\AI\\\\chatterbox/);
    const offlineNsi = readRepoFile('release/installer-scripts/VoxClone-FullOffline.nsi');
    const webNsi = readRepoFile('release/installer-scripts/VoxClone-WebInstaller.nsi');
    for (const [name, src] of [['FullOffline.nsi', offlineNsi], ['WebInstaller.nsi', webNsi]] as const) {
      expect(src, name).not.toMatch(/runtime\\\\?chatterbox/);
      expect(src, name).not.toMatch(/ResembleAI/);
      expect(src, name).not.toMatch(/SecChatterbox/);
      expect(src, name).not.toMatch(/chatterbox-env/);
    }
  });

  it.skipIf(!hasReleaseFiles)('the shipped third-party license list no longer claims a Chatterbox bundle', () => {
    const licenses = readRepoFile('release/THIRD-PARTY-LICENSES.txt');
    expect(licenses).not.toMatch(/ResembleAI/);
    expect(licenses).not.toMatch(/coqui-tts/);
  });
});
