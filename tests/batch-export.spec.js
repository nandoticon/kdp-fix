import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ serviceWorkers: 'block' });
const fixture = path.join(__dirname, 'fixtures', 'test.epub');

test('download all as ZIP exports repaired EPUBs', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  const buf = fs.readFileSync(fixture);
  await page.evaluate(async bytes => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(bytes)], 'a.epub', { type: 'application/epub+zip' }));
    dt.items.add(new File([new Uint8Array(bytes)], 'b.epub', { type: 'application/epub+zip' }));
    const input = /** @type {any} */ (document.getElementById('file'));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, Array.from(buf));
  await page.waitForSelector('#btnDlAll', { state: 'visible', timeout: 30000 });
  const downloadPromise = page.waitForEvent('download');
  await page.click('#btnDlAll');
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('fixed-epubs.zip');
});