import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ serviceWorkers: 'block' });
const fixture = path.join(__dirname, 'fixtures', 'test.epub');

test('metadata editor exposes a language picker', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  await page.setInputFiles('#file', fixture);
  const card = page.locator('.result-card:not(.is-error)').first();
  await expect(card).toBeVisible({ timeout: 30000 });
  await card.locator('.result-actions button').nth(0).click();
  await expect(page.locator('#modal-metadata')).toHaveClass(/active/);
  const select = page.locator('#edit-language');
  await expect(select).toBeVisible();
  const options = await select.locator('option').count();
  expect(options).toBeGreaterThan(5);
  await select.selectOption('pt');
  await page.click('#metadata-save');
  await expect(page.locator('#modal-metadata')).not.toHaveClass(/active/);
});