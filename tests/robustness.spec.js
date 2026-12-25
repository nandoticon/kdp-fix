import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ serviceWorkers: 'block' });
const fixture = path.join(__dirname, 'fixtures', 'test.epub');
const coverPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nYQAAAAASUVORK5CYII=',
  'base64'
);

async function buildEpub(page, { includeMimetype = true, includeMetadata = true } = {}) {
  const bytes = await page.evaluate(async options => {
    const blobWriter = new zip.BlobWriter('application/epub+zip');
    const writer = new zip.ZipWriter(blobWriter, { extendedTimestamp: false });
    if (options.includeMimetype) {
      await writer.add('mimetype', new zip.TextReader('application/epub+zip'), { level: 0 });
    }
    await writer.add('META-INF/container.xml', new zip.TextReader(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">' +
      '<rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    ));
    const metadata = options.includeMetadata
      ? '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Base</dc:title><dc:language>en</dc:language></metadata>'
      : '';
    await writer.add('OPS/book.opf', new zip.TextReader(
      '<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0">' +
      metadata +
      '<manifest><item id="ch1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest>' +
      '<spine><itemref idref="ch1"/></spine></package>'
    ));
    await writer.add('OPS/chapter.xhtml', new zip.TextReader(
      '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml">' +
      '<head><title>Ch</title></head><body><h1>Chapter</h1><p>Hello</p></body></html>'
    ));
    await writer.close();
    const blob = await blobWriter.getData();
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, { includeMimetype, includeMetadata });
  return Buffer.from(bytes);
}

test('starts and keeps controls usable when browser storage throws', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new DOMException('blocked', 'SecurityError'); };
    Storage.prototype.setItem = () => { throw new DOMException('blocked', 'SecurityError'); };
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true, null, { timeout: 5000 });
  await page.click('#lang-toggle');
  await page.click('#theme-toggle');
  expect(pageErrors).toEqual([]);
});

test('updated cover images render under the page CSP', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  await page.setInputFiles('#file', fixture);
  const card = page.locator('.result-card:not(.is-error)').first();
  await expect(card).toBeVisible({ timeout: 30000 });
  await card.locator('input[type=file]').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: coverPng });
  const image = page.locator('.result-card:not(.is-error) .cover-preview img').first();
  await expect(image).toHaveCount(1);
  await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
});

test('a pending cover update cannot mutate a newer upload batch', async ({ page }) => {
  await page.addInitScript(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name === 'slow-cover.png') {
        return new Promise(resolve => setTimeout(async () => resolve(await original.call(this)), 800));
      }
      return original.call(this);
    };
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  await page.setInputFiles('#file', fixture);
  const firstCard = page.locator('.result-card:not(.is-error)').first();
  await expect(firstCard).toBeVisible({ timeout: 30000 });
  await firstCard.locator('input[type=file]').setInputFiles({ name: 'slow-cover.png', mimeType: 'image/png', buffer: coverPng });
  await page.setInputFiles('#file', { name: 'second.epub', mimeType: 'application/epub+zip', buffer: fs.readFileSync(fixture) });
  const secondCard = page.locator('.result-card:not(.is-error)').first();
  await expect(secondCard.locator('h3')).toHaveText('second.epub', { timeout: 30000 });
  const before = await secondCard.innerText();
  await page.waitForTimeout(1200);
  expect(await secondCard.innerText()).toBe(before);
});

test('malformed uploads show error cards and valid uploads recover', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  await page.setInputFiles('#file', { name: 'bad.epub', mimeType: 'application/epub+zip', buffer: Buffer.from('not a zip') });
  await expect(page.locator('.result-card.is-error')).toHaveCount(1, { timeout: 15000 });
  await page.setInputFiles('#file', { name: 'empty.epub', mimeType: 'application/epub+zip', buffer: Buffer.alloc(0) });
  await expect(page.locator('.result-card.is-error')).toHaveCount(1, { timeout: 15000 });
  await page.setInputFiles('#file', fixture);
  await expect(page.locator('.result-card:not(.is-error)')).toHaveCount(1, { timeout: 30000 });
  expect(pageErrors).toEqual([]);
});

test('failed conversion requests report an error without leaving a processing state', async ({ page }) => {
  await page.route('**/api/converter/health', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ available: true })
  }));
  await page.route('**/api/converter/convert*', route => route.abort());
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  await page.selectOption('#processing-mode', 'convert');
  await page.setInputFiles('#file', fixture);
  await expect(page.locator('.result-card.is-error')).toHaveCount(1, { timeout: 15000 });
  await expect(page.locator('#main_status')).not.toHaveText(/Processing/i);
  await expect(page.locator('#processing-mode')).toBeEnabled();
});

test('missing mimetype is repaired so the EPUB can be downloaded', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  const epub = await buildEpub(page, { includeMimetype: false });
  await page.setInputFiles('#file', { name: 'no-mime.epub', mimeType: 'application/epub+zip', buffer: epub });
  const card = page.locator('.result-card:not(.is-error)').first();
  await expect(card).toBeVisible({ timeout: 30000 });
  await expect(card.locator('.optimization-checklist')).toContainText('EPUB mimetype repaired');
  const downloadPromise = page.waitForEvent('download');
  await card.locator('.result-actions button').nth(2).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('no-mime.epub');
});

test('EPUBs without metadata can update their cover and metadata', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  const epub = await buildEpub(page, { includeMetadata: false });
  await page.setInputFiles('#file', { name: 'no-meta.epub', mimeType: 'application/epub+zip', buffer: epub });
  const card = page.locator('.result-card:not(.is-error)').first();
  await expect(card).toBeVisible({ timeout: 30000 });
  await card.locator('input[type=file]').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: coverPng });
  const image = page.locator('.result-card:not(.is-error) .cover-preview img').first();
  await expect(image).toHaveCount(1);
  await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
  await page.locator('.result-card:not(.is-error) .result-actions button').nth(0).click();
  await expect(page.locator('#modal-metadata')).toHaveClass(/active/);
  await page.fill('#edit-title', 'Added Title');
  await page.click('#metadata-save');
  await expect(page.locator('#modal-metadata')).not.toHaveClass(/active/);
  await expect(page.locator('.result-card:not(.is-error)')).toContainText('Added Title');
});
