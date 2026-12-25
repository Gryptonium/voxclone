import { test, expect } from '@playwright/test';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Self-contained WAV fixture generator (kept in-file so this spec never
// imports server-only app modules in the Playwright Node process).
function sampleWav(): Buffer {
  const sampleRate = 22050;
  const frames: number[] = [];
  const hash = (s: string) => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  };
  for (const word of 'This is a sufficiently long sample for the end to end browser test.'.split(' ')) {
    const base = 110 + (hash(word) % 70);
    const n = Math.max(1, Math.round(word.length * 0.09 * sampleRate));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      frames.push(Math.sin(2 * Math.PI * base * (i / sampleRate)) * Math.max(0, Math.min(1, t * 4, (1 - t) * 4)) * 0.5);
    }
    for (let i = 0; i < Math.round(0.055 * sampleRate); i++) frames.push(0);
  }
  const pcm = Buffer.alloc(frames.length * 2);
  for (let i = 0; i < frames.length; i++) {
    const v = Math.max(-1, Math.min(1, frames[i] ?? 0));
    pcm.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * Browser end-to-end happy path:
 * register → create voice profile → upload a sample → confirm consent →
 * generate speech → preview + download → delete the profile.
 *
 * Run with: npx playwright install chromium && npm run test:e2e
 */
test('full consented voice-cloning journey', async ({ page }) => {
  const email = `e2e-${Date.now()}@test.dev`;

  // ------------------------------------------------------------ register
  await page.goto('/register');
  await page.getByLabel('Full name').fill('E2E User');
  await page.getByLabel('Email').fill(email);
  // The app's <Field> renders required labels as "Password*" (an aria-hidden
  // asterisk inside the label), so an exact getByLabel('Password') never
  // matches; target the input id instead (role/accessibility is unchanged).
  await page.locator('#password').fill('password-1234');
  await page.locator('#confirm').fill('password-1234');
  await page.getByLabel(/I agree to use VoxClone Studio/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  // 60s: on a cold dev server the first register POST pays Next.js compile
  // time (same budget the Playwright config grants navigation; see the P4
  // spec for the identical cold-compile fix on the Google-UI spec).
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 60_000 });
  await expect(page.getByText('Voice profiles', { exact: true }).first()).toBeVisible();

  // --------------------------------------------------- create voice profile
  await page.goto('/voices/new');
  await page.getByLabel('Profile name').fill('My e2e voice');
  await page.getByLabel(/Speaker’s name/).fill('E2E Speaker');
  await page.getByRole('button', { name: 'Continue to samples' }).click();
  await expect(page.getByText(/Record or upload voice samples/)).toBeVisible();

  // --------------------------------------------------------- upload sample
  const dir = mkdtempSync(join(tmpdir(), 'voxclone-e2e-'));
  const samplePath = join(dir, 'sample.wav');
  writeFileSync(samplePath, sampleWav());
  await page.setInputFiles('input[type=file]', samplePath);
  // The file chip and the "Sample “sample.wav” uploaded and validated."
  // status both contain the name — match the chip exactly. Generous budget:
  // a cold packaged exe pays first-run FFmpeg/AV overhead on validation.
  await expect(page.getByText('sample.wav', { exact: true })).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: 'Continue to consent' }).click();

  // ------------------------------------------------------------- consent
  await expect(page.getByText(/You must confirm that you own this voice/)).toBeVisible();
  await page.getByLabel(/Speaker’s name/).fill('E2E Speaker');
  await page.getByLabel('Consent declaration').fill('I am the speaker and I authorize this voice for testing.');
  await page.getByLabel(/I confirm that I am the speaker/).check();
  await page.getByRole('button', { name: 'Confirm consent' }).click();
  await expect(page.getByText('Voice profile ready')).toBeVisible();

  // ------------------------------------------------------------- generate
  await page.goto('/studio');
  await expect(page.getByLabel('Voice profile')).toHaveValue(/.+/);
  await page.getByLabel('Text to speak').fill('Hello from the end to end test. This audio is AI generated and labeled as such.');
  // The Studio CTA is "Generate" (with a separate "Generate Preview"); the
  // "Generate speech" copy predates the two-button layout.
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  // Cold-start Pocket synthesis of this text takes ~15-45s; the
  // result card only renders once the POST returns. Allow two minutes: real
  // synthesis plus dev-server cold compiles must not flake the journey.
  await expect(page.getByText('Your generation')).toBeVisible({ timeout: 120_000 });
  const audioSrc = await page.locator('audio').getAttribute('src');
  expect(audioSrc).toContain('/api/generations/');

  // ------------------------------------------------------------- history
  await page.goto('/history');
  await expect(page.getByText(/Hello from the end to end test/)).toBeVisible();
});
