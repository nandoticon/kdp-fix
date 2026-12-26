import { test, expect } from '@playwright/test';
test.use({ serviceWorkers: 'block' });

test('PWA install affordances are present', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  await expect(page.locator('#btn-install')).toBeAttached();
  await expect(page.locator('#ios-install-hint')).toBeAttached();
});