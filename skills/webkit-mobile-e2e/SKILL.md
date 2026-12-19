---
name: webkit-mobile-e2e
description: Write and run fast, parallel Playwright E2E tests on WebKit and iPhone viewports, including offline and PWA checks. Use for any E2E or browser test task, especially Safari and mobile targets.
---

# webkit-mobile-e2e

## Why WebKit
Safari on iPhone and Mac is a real target. Chromium-only tests miss Safari bugs (storage, 100vh, input zoom, service worker differences). Test WebKit with a mobile device profile first, then desktop WebKit, then Chromium.

## One-time setup (pre-approved)
```bash
npm i -D @playwright/test
npx playwright install webkit chromium
# Linux may need system libs:
npx playwright install-deps webkit
```
Check `command -v` and `npx playwright --version` before reinstalling.

## `playwright.config.ts` baseline
```ts
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: process.env.CI ? 4 : 6,        // 10 only when the local LLM is idle
  retries: 1,                              // 1 retry max, then investigate (see anti-loop rules)
  timeout: 20_000,
  expect: { timeout: 5_000 },
  reporter: [['line'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'iphone-webkit', use: { ...devices['iPhone 14'] } },   // default dev project
    { name: 'desktop-webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: 'npm run build && npm run preview -- --port 4173',
    url: 'http://localhost:4173',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
```
Test the production build (`preview`), not the dev server, when checking PWA or service worker behavior.

## Commands
- Dev loop (fast): `npx playwright test --project=iphone-webkit --reporter=line e2e/<file>.spec.ts`
- Full pass: `npx playwright test --reporter=line 2>&1 | tail -n 40`
- Flaky check: `npx playwright test <file> --repeat-each=5 --project=iphone-webkit`
- Only failures: `npx playwright test --last-failed`
- Debug one test: `npx playwright test -g "<test name>" --trace on` then read the trace summary, not the whole report.

## Writing tests
- Locators: `getByRole`, `getByLabel`, `getByText`. Avoid CSS and XPath selectors.
- Web-first assertions only: `await expect(locator).toBeVisible()`. Never `waitForTimeout`.
- Each test is independent. Fresh `context` per test. Seed state through the app's own API or `page.addInitScript`, not through another test.
- Reuse login with `storageState` created once in a global setup (only if the app has auth).
- Keep tests short: one behavior each, under 30 lines.

## Offline and PWA checks (use these for PWAs)
```ts
test('works offline after first load', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('main')).toBeVisible();
});

test('persists data across reload', async ({ page }) => {
  await page.goto('/');
  // create something, then:
  await page.reload();
  // assert it is still there
});

test('no horizontal scroll on phone', async ({ page }) => {
  await page.goto('/');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(overflow).toBe(false);
});
```
Also check: input font size is at least 16px, tap targets at least 44px, the manifest loads, no console errors (`page.on('console', ...)`, fail on `error`).

## Parallel isolation rules
- Workers must not share ports, files, or database rows. Use per-worker data: `test.info().workerIndex` in names or IDs.
- Never mutate global app state from a test that runs in parallel with others.

## Reporting
Final output: `E2E: <passed>/<total> on <projects>. Failures: <test name: first error line>.` Save the full report path (`playwright-report/`), do not paste it.

## When a test fails
1. Read the first error line and the failing locator only.
2. Check one hypothesis (selector, timing, or real bug). Fix once.
3. Same failure twice: stop repeating it. Look at the trace screenshot, then try a different approach (see AGENTS.md anti-loop rules).
4. Never mark a test as skipped or loosen an assertion just to make it pass. Report it instead.

## Do not
- Do not run all three projects on every edit. Run `iphone-webkit` during development and all projects once before finishing.
- Do not add visual snapshot tests unless asked. They are slow and flaky across machines.
