import { test, expect } from '@playwright/test';

test('loads offline after first visit', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('main')).toBeVisible();
});

test('has no horizontal scroll on a phone', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(overflow).toBe(false);
});

test('manifest loads without 404', async ({ page }) => {
  const response = await page.goto('/manifest.json');
  expect(response && response.ok()).toBeTruthy();
});