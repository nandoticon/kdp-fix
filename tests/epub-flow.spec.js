import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('uploads, repairs, edits metadata, previews, and downloads an EPUB', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);

  await page.setInputFiles('#file', path.join(__dirname, 'fixtures', 'test.epub'));

  await expect(page.locator('.result-card').first()).toBeVisible({ timeout: 30000 });

  await page.locator('.result-card button', { hasText: /Preview/i }).first().click();
  const frame = page.frameLocator('#reader-frame');
  await expect(frame.locator('body')).toContainText('Hello Kindle', { timeout: 15000 });

  await page.click('#reader-close');

  await page.locator('.result-card button', { hasText: /Edit Meta/i }).first().click();
  await page.fill('#edit-title', 'Edited Title');
  await page.click('#metadata-save');
  await expect(page.locator('.result-card').first()).toContainText('Edited Title');

  const downloadPromise = page.waitForEvent('download');
  await page.locator('.result-card button', { hasText: /Download/i }).first().click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.epub$/i);
});