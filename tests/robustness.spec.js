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

async function buildEpub(page, { includeMimetype = true, includeMetadata = true, mimetypeBytes = null, chapterHtml = null } = {}) {
  const bytes = await page.evaluate(async options => {
    const blobWriter = new zip.BlobWriter('application/epub+zip');
    const writer = new zip.ZipWriter(blobWriter, { extendedTimestamp: false });
    if (options.includeMimetype) {
      if (options.mimetypeBytes) {
        await writer.add('mimetype', new zip.Uint8ArrayReader(new Uint8Array(options.mimetypeBytes)), { level: 0 });
      } else {
        await writer.add('mimetype', new zip.TextReader('application/epub+zip'), { level: 0 });
      }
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
    const chapter = options.chapterHtml ??
      '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml">' +
      '<head><title>Ch</title></head><body><h1>Chapter</h1><p>Hello</p></body></html>';
    await writer.add('OPS/chapter.xhtml', new zip.TextReader(chapter));
    await writer.close();
    const blob = await blobWriter.getData();
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, { includeMimetype, includeMetadata, mimetypeBytes, chapterHtml });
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
  await page.waitForFunction(() => window.__kdpReady === true);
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
  await expect.poll(() => image.evaluate(img => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)).toBe(true);
});

test('a pending cover update cannot mutate a newer upload batch', async ({ page }) => {
  await page.addInitScript(() => {
    const original = File.prototype.arrayBuffer;
    const gate = { started: false, release: null };
    /** @type {any} */ (window).__coverGate = gate;
    File.prototype.arrayBuffer = function () {
      if (this.name === 'slow-cover.png') {
        gate.started = true;
        return new Promise(resolve => {
          gate.release = () => original.call(this).then(resolve);
        });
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
  await page.waitForFunction(() => /** @type {any} */ (window).__coverGate.started === true);
  await page.setInputFiles('#file', { name: 'second.epub', mimeType: 'application/epub+zip', buffer: fs.readFileSync(fixture) });
  const secondCard = page.locator('.result-card:not(.is-error)').first();
  await expect(secondCard.locator('h3')).toHaveText('second.epub', { timeout: 30000 });
  const before = await secondCard.innerText();
  await page.evaluate(async () => {
    await /** @type {any} */ (window).__coverGate.release();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(await secondCard.innerText()).toBe(before);
  await expect(secondCard.locator('.cover-preview img')).toHaveCount(0);
});

test('malformed uploads show error cards and valid uploads recover', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  await page.setInputFiles('#file', { name: 'bad.epub', mimeType: 'application/epub+zip', buffer: Buffer.from('not a zip') });
  const errorCards = page.locator('.result-card.is-error');
  await expect(errorCards).toHaveCount(1, { timeout: 15000 });
  await expect(errorCards).toContainText('bad.epub');
  await page.setInputFiles('#file', { name: 'empty.epub', mimeType: 'application/epub+zip', buffer: Buffer.alloc(0) });
  await expect(errorCards).toHaveCount(1, { timeout: 15000 });
  await expect(errorCards).toContainText('empty.epub');
  await page.setInputFiles('#file', fixture);
  await expect(page.locator('.result-card:not(.is-error)')).toHaveCount(1, { timeout: 30000 });
  await expect(errorCards).toHaveCount(0);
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
  await expect.poll(() => image.evaluate(img => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)).toBe(true);
  await page.locator('.result-card:not(.is-error) .result-actions button').nth(0).click();
  await expect(page.locator('#modal-metadata')).toHaveClass(/active/);
  await page.fill('#edit-title', 'Added Title');
  await page.click('#metadata-save');
  await expect(page.locator('#modal-metadata')).not.toHaveClass(/active/);
  await expect(page.locator('.result-card:not(.is-error)')).toContainText('Added Title');
});

test('corrupted mimetype bytes are repaired so the EPUB can be downloaded', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  const epub = await buildEpub(page, { mimetypeBytes: [0x80, 0xff, 0xfe, 0x00] });
  await page.setInputFiles('#file', { name: 'bad-mime.epub', mimeType: 'application/epub+zip', buffer: epub });
  const card = page.locator('.result-card:not(.is-error)').first();
  await expect(card).toBeVisible({ timeout: 30000 });
  await expect(card.locator('.optimization-checklist')).toContainText('EPUB mimetype repaired');
  const downloadPromise = page.waitForEvent('download');
  await card.locator('.result-actions button').nth(2).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('bad-mime.epub');
});

test('ZIP entry expansion is bounded while streaming and cannot allocate past the limit', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  const result = await page.evaluate(async () => {
    const enginePath = '/js/epub-engine.js';
    const {
      BoundedUint8ArrayWriter,
      BoundedZipBlobReader,
      EPUBBook,
      ZipExpansionBudget
    } = await import(enginePath);

    const blobWriter = new zip.BlobWriter('application/zip');
    const zipWriter = new zip.ZipWriter(blobWriter);
    await zipWriter.add('big.bin', new zip.Uint8ArrayReader(new Uint8Array(64).fill(65)));
    await zipWriter.close();
    const reader = new zip.ZipReader(new zip.BlobReader(await blobWriter.getData()));
    const entries = await reader.getEntries();
    let streamError = '';
    try {
      await entries[0].getData(new BoundedUint8ArrayWriter(8));
    } catch (error) {
      streamError = error.message;
    }
    await reader.close();

    const bombWriter = new zip.BlobWriter('application/zip');
    const bombZipWriter = new zip.ZipWriter(bombWriter);
    await bombZipWriter.add('bomb.bin', new zip.Uint8ArrayReader(new Uint8Array(4 * 1024 * 1024)));
    await bombZipWriter.close();
    const bombBlob = await bombWriter.getData();
    const budget = new ZipExpansionBudget(0, 512 * 1024);
    const budgetReader = new BoundedZipBlobReader(bombBlob);
    const budgetZipReader = new zip.ZipReader(budgetReader);
    const bombEntries = await budgetZipReader.getEntries();
    budgetReader.startEntry(budget, bombEntries[0].compressionMethod);
    const budgetWriter = new BoundedUint8ArrayWriter(budget.limit - budget.stored, length => {
      budget.releaseReservation();
      budget.accept(length);
    });
    let maxChunk = 0;
    const writeChunk = budgetWriter.writeUint8Array.bind(budgetWriter);
    budgetWriter.writeUint8Array = chunk => {
      maxChunk = Math.max(maxChunk, chunk.length);
      return writeChunk(chunk);
    };
    let budgetError = '';
    zip.configure({ chunkSize: 4096 });
    try {
      await bombEntries[0].getData(budgetWriter, { useWebWorkers: true, useCompressionStream: false });
    } catch (error) {
      budgetError = error.message;
    } finally {
      zip.configure({ chunkSize: 524288 });
      await budgetZipReader.close();
    }

    const originalZipReader = zip.ZipReader;
    zip.ZipReader = class {
      async getEntries() {
        return [{
          filename: 'huge.bin',
          directory: false,
          uncompressedSize: 1,
          getData(writer) {
            writer.writeUint8Array({ length: 512 * 1024 * 1024 + 1 });
            return writer.getData();
          }
        }];
      }
      async close() {}
    };
    let epubError = '';
    try {
      await new EPUBBook().readEPUB(new Blob(['x']));
    } catch (error) {
      epubError = error.message;
    } finally {
      zip.ZipReader = originalZipReader;
    }
    return { streamError, budgetError, maxChunk, budgetLimit: budget.limit, epubError };
  });
  expect(result.streamError).toContain('512 MiB');
  expect(result.budgetError).toContain('512 MiB');
  expect(result.maxChunk).toBeLessThan(result.budgetLimit);
  expect(result.epubError).toContain('512 MiB');
});

test('reader preview stays script-disabled without sandbox console warnings', async ({ page }) => {
  const consoleMessages = [];
  page.on('console', message => consoleMessages.push(message.text()));
  await page.goto('/');
  await page.waitForFunction(() => window.__kdpReady === true);
  const epub = await buildEpub(page, {
    chapterHtml: '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml">' +
      '<head><title>Ch</title></head><body><h1>Chapter</h1>' +
      '<script>parent.document.body.dataset.previewScriptRan="yes"</script>' +
      '<img src="missing.png" onerror="parent.document.body.dataset.previewScriptRan=\'img\'">' +
      '<p>Safe</p></body></html>'
  });
  await page.setInputFiles('#file', { name: 'scripted.epub', mimeType: 'application/epub+zip', buffer: epub });
  const card = page.locator('.result-card:not(.is-error)').first();
  await expect(card).toBeVisible({ timeout: 30000 });
  await card.locator('.result-actions button').nth(1).click();
  await expect(page.locator('#modal-reader')).toHaveClass(/active/);
  const frame = page.frameLocator('#reader-frame');
  await expect(frame.locator('h1')).toHaveText('Chapter');
  const csp = await frame.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toContain("script-src 'none'");
  expect(await frame.locator('script, [onerror], [onload]').count()).toBe(0);
  await frame.locator('body').evaluate(() => new Promise(resolve => {
    const settle = () => requestAnimationFrame(() => requestAnimationFrame(resolve));
    if (document.readyState === 'complete') settle();
    else window.addEventListener('load', settle, { once: true });
  }));
  expect(await page.evaluate(() => document.body.dataset.previewScriptRan)).toBeUndefined();
  expect(consoleMessages.filter(text => /Blocked script execution|Refused to execute|Content Security Policy/i.test(text))).toEqual([]);
});
