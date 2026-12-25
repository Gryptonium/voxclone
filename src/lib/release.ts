/**
 * VoxClone Studio — release metadata.
 *
 * Single source of truth for the running build's version identity. Surfaced
 * through the public /api/config `release` block and the Settings "About"
 * card, and kept in lockstep with release/version-lock.json and the NSIS
 * installer version resources (the release checklist pins all four).
 *
 * This is intentionally hand-maintained: release builds are cut from a
 * verified commit, so the values below are bumped together with
 * version-lock.json at release time — never derived from the environment,
 * which would differ between localhost and the installed offline build.
 */
export const RELEASE = {
  /** Product name, as shown in the UI. */
  productName: 'VoxClone Studio — Consented AI Voice Cloning',
  /** Release version (mirrors package.json + version-lock.json + NSIS). */
  version: '1.1.0',
  /** Release build date (UTC). */
  buildDate: '2026-09-20',
  /** Source commit this release was cut from (release checklist §28). */
  commit: '0166a16196dac32edbf6529a1f3822b7566fcaa1',
} as const;
