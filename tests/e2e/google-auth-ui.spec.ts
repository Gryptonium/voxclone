import { test, expect } from '@playwright/test';

/**
 * M19A-P4 — browser proof for the Google authentication UI on /login and
 * /register. No real Google credentials are involved (mission §24): the
 * local environment has no GOOGLE_CLIENT_* configured, so the unconfigured
 * path exercised here is the REAL deployment-shape behavior — the button
 * preflights the P3 start route, receives the sanitized 503, and renders a
 * truthful inline message instead of navigating to a raw JSON error page.
 *
 * The email/password forms are regression-checked in the same run: the
 * Google entry point must not disturb the existing journeys (mission §2),
 * and the full register→dashboard happy path remains in happy-path.spec.ts.
 */

/**
 * Next.js injects a hidden app-router announcer with role="alert" into the
 * body; scope assertions to the app's own OAuth error box.
 */
function alertBox(page: import('@playwright/test').Page) {
  return page.locator('[role="alert"]:not(#__next-route-announcer__)');
}

test.describe('Google auth entry point — /register (real unconfigured path)', () => {
  test('renders button + divider, password form intact, unavailable message is truthful', async ({ page }) => {
    await page.goto('/register');

    // Shared entry point renders with accessible name and the divider.
    const google = page.getByRole('button', { name: 'Continue with Google' });
    await expect(google).toBeVisible();
    await expect(page.getByText('or', { exact: true })).toBeVisible();

    // Existing registration form is untouched and still works.
    await expect(page.getByLabel('Full name')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible();

    // Unconfigured provider (the real local shape): controlled inline error,
    // no navigation away, no raw JSON/stack/secret material.
    await google.click();
    await expect(alertBox(page)).toHaveText(/Google sign-in is currently unavailable/i);
    expect(page.url()).not.toContain('/api/auth/google');
    const body = await page.locator('body').innerText();
    expect(body).not.toMatch(/client_secret|GOOGLE_CLIENT|at .*route\.ts|Error:/i);

    // The button recovers: it is re-enabled after the failed attempt.
    await expect(google).toBeEnabled();
  });

  test('email/password registration still completes to the dashboard', async ({ page }) => {
    await page.goto('/register');
    await page.getByLabel('Full name').fill('P4 Regression User');
    await page.getByLabel('Email').fill(`p4-reg-${Date.now()}@test.dev`);
    await page.locator('#password').fill('password-1234');
    await page.locator('#confirm').fill('password-1234');
    await page.getByLabel(/I agree to use VoxClone Studio/).check();
    await page.getByRole('button', { name: 'Create account' }).click();
    // On a cold Playwright webserver the register API route still needs its
    // first dev compile (the config already budgets 60s navigation for this);
    // the 5s default expect timeout expires mid-compile and flakes the run.
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 60_000 });
  });
});

test.describe('Google auth entry point — /login', () => {
  test('renders button + divider with the password form intact', async ({ page }) => {
    await page.goto('/login');

    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    await expect(page.getByText('or', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
  });

  test('unconfigured provider yields the same truthful inline message', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(alertBox(page)).toHaveText(/Google sign-in is currently unavailable/i);
    await expect(page).toHaveURL(/\/login/); // never navigated away
  });

  test('sanitized callback error codes render truthful copy and are cleaned from the URL', async ({ page }) => {
    // Drive the page as if returning from the P3 callback with a sanitized
    // error (the exact URL shape P3's 303 produces).
    await page.goto('/login?error=ACCOUNT_LINK_REQUIRED&email=someone%40example.com');
    await expect(alertBox(page)).toHaveText(
      /An existing VoxClone account already uses this email\. Sign in with your existing VoxClone account, then connect Google from Account Settings\./i
    );
    // Mission §15: consumed error params do not linger in the URL.
    await expect(page).not.toHaveURL(/error=ACCOUNT_LINK_REQUIRED/);
    // Related next param is untouched; unrelated navigation still works.
    await page.goto('/login?error=GOOGLE_CANCELLED');
    await expect(alertBox(page)).toHaveText(/Google sign-in was cancelled/i);
    await expect(page).not.toHaveURL(/error=GOOGLE_CANCELLED/);
  });

  test('unknown callback error codes fall back safely without leaking details', async ({ page }) => {
    await page.goto('/login?error=SOMETHING_UNRECOGNIZED_XYZ');
    await expect(alertBox(page)).toHaveText(/We couldn\u2019t sign you in with Google\. Please try again\./i);
    await expect(page).not.toHaveURL(/error=/);
  });

  test('responsive: no overflow at mobile and tablet widths (mission §17)', async ({ page }) => {
    for (const width of [375, 768]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/login');
      const button = page.getByRole('button', { name: 'Continue with Google' });
      await expect(button).toBeVisible();
      // The button stays inside the auth card and text stays readable.
      const box = await button.boundingBox();
      expect(box).toBeTruthy();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      // No horizontal document overflow at this width.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await page.goto('/register');
      await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
      const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow2).toBeLessThanOrEqual(0);
    }
  });

  test('a ?next=/studio destination is preserved in the Google start handoff URL', async ({ page }) => {
    await page.goto('/login?next=%2Fstudio');
    // Interception: answer the component's preflight FETCH with an opaque
    // 307 (what a configured server returns) and let the resulting document
    // navigation land on a fulfillable page. The asserted URL — including
    // the preserved destination — is exactly what the component constructed.
    await page.route('**/api/auth/google/start?next=%2Fstudio', (route) => {
      if (route.request().resourceType() === 'fetch') {
        return route.fulfill({ status: 307, headers: { location: 'https://accounts.google.test/authorize' } });
      }
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>handoff-ok</body></html>' });
    });
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page).toHaveURL(/\/api\/auth\/google\/start\?next=%2Fstudio/); // next survived the handoff
    await expect(page.getByText('handoff-ok')).toBeVisible();
  });
});
