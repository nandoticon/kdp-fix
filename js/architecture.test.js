import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('every HTML fragment is mounted by the bootstrap module and cached offline', async () => {
    const bootstrap = await readFile(new URL('./bootstrap.js', import.meta.url), 'utf8');
    const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
    const serviceWorker = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
    const fragments = [...bootstrap.matchAll(/\['([^']+)',\s*'\.\.\/partials\/([^']+)'\]/g)];

    assert.ok(fragments.length > 0, 'Expected at least one mounted HTML fragment');
    for (const [, mountId, filename] of fragments) {
        assert.match(html, new RegExp(`id="${mountId}"`), `Missing mount point #${mountId}`);
        await readFile(new URL(`../partials/${filename}`, import.meta.url));
        assert.ok(serviceWorker.includes(`'partials/${filename}'`), `Fragment ${filename} is not cached offline`);
    }
});

test('every stylesheet imported by the CSS entrypoint exists', async () => {
    const styles = await readFile(new URL('../styles.css', import.meta.url), 'utf8');
    const imports = [...styles.matchAll(/@import url\("([^"]+)"\);/g)].map(match => match[1]);

    assert.ok(imports.length > 0, 'Expected styles.css to import modular stylesheets');
    for (const path of imports) {
        await readFile(new URL(`../${path}`, import.meta.url));
    }
});

test('favicon and installable app icons are local assets', async () => {
    const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
    const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
    const serviceWorker = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
    const faviconPaths = [...html.matchAll(/href="(icons\/[^"]+)"/g)].map(match => match[1]);

    assert.ok(faviconPaths.includes('icons/favicon.svg'), 'Expected an SVG favicon');
    assert.ok(faviconPaths.includes('icons/apple-touch-icon.png'), 'Expected an Apple touch icon');
    for (const path of faviconPaths) {
        await readFile(new URL(`../${path}`, import.meta.url));
        assert.ok(serviceWorker.includes(`'${path}'`), `Favicon ${path} is not cached offline`);
    }
    for (const icon of manifest.icons) {
        assert.ok(!/^https?:/i.test(icon.src), `App icon should be local: ${icon.src}`);
        await readFile(new URL(`../${icon.src}`, import.meta.url));
        assert.ok(serviceWorker.includes(`'${icon.src}'`), `App icon ${icon.src} is not cached offline`);
    }
    assert.ok(manifest.icons.some(icon => icon.purpose === 'maskable'), 'Expected a dedicated maskable icon');
});

test('optional converter health requests bypass service-worker caching', async () => {
    const serviceWorker = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
    const checker = await readFile(new URL('./converter-availability.js', import.meta.url), 'utf8');
    const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
    const partials = await readFile(new URL('../partials/workspace.html', import.meta.url), 'utf8');
    const converter = await readFile(new URL('../backend/server.py', import.meta.url), 'utf8');
    const dockerfile = await readFile(new URL('../Dockerfile.vercel', import.meta.url), 'utf8');
    const vercelConfig = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));

    assert.match(serviceWorker, /pathname\.startsWith\(converterApiPath\)\) return/);
    assert.match(checker, /cache:\s*'no-store'/);
    assert.match(app, /showConverterAvailability\(/);
    assert.match(app, /handleConversionFiles\(/);
    assert.match(partials, /id="conversion-status"/);
    assert.match(partials, /EPUB repair still works offline/);
    assert.match(partials, /id="processing-mode"/);
    assert.match(converter, /\/api\/converter\/health/);
    assert.match(converter, /\/api\/converter\/convert/);
    assert.match(dockerfile, /apt-get install .*calibre/s);
    assert.equal(vercelConfig.services.app.runtime, 'container');
    assert.equal(vercelConfig.services.app.entrypoint, 'Dockerfile.vercel');
    assert.equal(vercelConfig.rewrites[0].destination.service, 'app');
    assert.ok(serviceWorker.includes("'js/converter-availability.js'"), 'Converter status module is not cached offline');
    assert.match(app, /void showConverterAvailability\(/, 'Converter status check must not block EPUB app startup');
});

test('light theme defines readable controls and inputs instead of retaining dark-mode colors', async () => {
    const baseStyles = await readFile(new URL('../styles/base.css', import.meta.url), 'utf8');
    const formStyles = await readFile(new URL('../styles/forms.css', import.meta.url), 'utf8');
    const resultStyles = await readFile(new URL('../styles/results.css', import.meta.url), 'utf8');

    assert.match(baseStyles, /body\.light-mode\s*\{[^}]*--input-text:\s*#1d1d1f/s);
    assert.match(baseStyles, /body\.light-mode\s*\{[^}]*--secondary-button-bg:\s*rgba\(0,\s*0,\s*0,/s);
    assert.match(formStyles, /input\[type="text"\][^{]*\{[^}]*color:\s*var\(--input-text\)/s);
    assert.match(resultStyles, /\.dl-btn\.btn-secondary\s*\{[^}]*color:\s*var\(--text-primary\)/s);
});

test('converter settings use the app glass-card form system and responsive disclosure', async () => {
    const formStyles = await readFile(new URL('../styles/forms.css', import.meta.url), 'utf8');
    const layoutStyles = await readFile(new URL('../styles/layout.css', import.meta.url), 'utf8');
    const resultStyles = await readFile(new URL('../styles/results.css', import.meta.url), 'utf8');
    const workspace = await readFile(new URL('../partials/workspace.html', import.meta.url), 'utf8');
    const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');

    assert.match(workspace, /class="conversion-controls"/);
    assert.match(workspace, /id="conversion-options" class="conversion-options" hidden/);
    assert.match(workspace, /data-lucide="cloud-upload"/);
    assert.match(formStyles, /\.conversion-controls\s*\{[^}]*background:\s*var\(--workspace-surface\)/s);
    assert.match(formStyles, /\.conversion-select:focus-visible/);
    assert.match(formStyles, /@media \(max-width:\s*520px\)/);
    assert.match(formStyles, /\.drop-zone\[aria-disabled="true"\]/);
    assert.match(layoutStyles, /\.container\s*\{[^}]*max-width:\s*1100px/s);
    assert.match(layoutStyles, /header\s*\{[^}]*animation:/s);
    assert.doesNotMatch(layoutStyles, /grid-template-areas/);
    assert.doesNotMatch(layoutStyles, /\.upload-section\s*\{[^}]*position:\s*sticky/s);
    assert.match(resultStyles, /#main_status:empty\s*\{\s*display:\s*none/s);
    assert.match(formStyles, /\.drop-zone\s*\{[^}]*background:\s*var\(--workspace-surface\)/s);
    assert.doesNotMatch(formStyles, /@media \(min-width:\s*1800px\)/);
    assert.match(formStyles, /@media \(max-width:\s*768px\)[\s\S]*?\.drop-zone\s*\{[^}]*min-height:\s*220px/);
    assert.match(app, /conversion_unsupported_files/);
    assert.match(app, /finally\s*\{[\s\S]*?fileInput\.disabled = false/);
});

test('inline layout styles moved to CSS classes and modals are accessible', async () => {
    const workspace = await readFile(new URL('../partials/workspace.html', import.meta.url), 'utf8');
    const overview = await readFile(new URL('../partials/overview.html', import.meta.url), 'utf8');
    const layoutStyles = await readFile(new URL('../styles/layout.css', import.meta.url), 'utf8');
    const formStyles = await readFile(new URL('../styles/forms.css', import.meta.url), 'utf8');
    const resultStyles = await readFile(new URL('../styles/results.css', import.meta.url), 'utf8');
    const ui = await readFile(new URL('./ui.js', import.meta.url), 'utf8');
    const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');

    assert.match(workspace, /class="bulk-edit"/);
    assert.match(workspace, /class="bulk-edit-grid"/);
    assert.match(overview, /class="changelog-section"/);
    assert.match(overview, /class="changelog-grid"/);
    assert.match(overview, /class="changelog-list"/);
    assert.doesNotMatch(overview, /style="(margin-top|font-size|color|display|grid-template-columns|list-style)/);
    assert.match(layoutStyles, /\.bulk-edit\s*\{/s);
    assert.match(layoutStyles, /\.changelog-section\s*\{/s);
    assert.match(formStyles, /@keyframes modalIn/);
    assert.match(resultStyles, /@keyframes cardIn/);
    assert.match(resultStyles, /\.dl-btn\.is-processing/);
    assert.match(resultStyles, /#main_status\[data-state='processing'\]/);
    assert.match(ui, /trapModalTab/);
    assert.match(ui, /focus\(\{ preventScroll: true \}\)/);
    assert.match(app, /trapModalTab/);
});

test('small-screen buttons keep usable touch targets without squeezing the header title', async () => {
    const formStyles = await readFile(new URL('../styles/forms.css', import.meta.url), 'utf8');
    const layoutStyles = await readFile(new URL('../styles/layout.css', import.meta.url), 'utf8');

    assert.match(formStyles, /@media \(max-width:\s*768px\)[\s\S]*?\.header-content\s*\{[^}]*flex-direction:\s*column/s);
    assert.match(formStyles, /\.header-buttons \.dl-btn\s*\{[^}]*width:\s*auto[^}]*min-height:\s*44px[^}]*white-space:\s*nowrap/s);
    assert.match(layoutStyles, /\.header-buttons button\s*\{[^}]*min-height:\s*44px[^}]*white-space:\s*nowrap/s);
});

test('reader preview shows the modal before loading the frame and keeps a light page', async () => {
    const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
    const preview = await readFile(new URL('./preview.js', import.meta.url), 'utf8');
    const formStyles = await readFile(new URL('../styles/forms.css', import.meta.url), 'utf8');
    const modals = await readFile(new URL('../partials/modals.html', import.meta.url), 'utf8');

    // The frame must load after the modal becomes visible, or some browsers
    // never paint the chapter text.
    assert.match(app, /setModalState\('modal-reader',\s*true\);\s*\n\s*renderReaderChapter\(\);/);
    // The reader panel must not run the transform entrance animation.
    assert.match(formStyles, /\.modal-reader\s*\{\s*animation:\s*none/);
    assert.match(formStyles, /#reader-frame\s*\{[^}]*color-scheme:\s*light/s);
    // The preview document forces dark text on a white page.
    assert.match(preview, /body\{background:#fff;color:#1d1d1f/);
    // Scripts stay blocked by the preview CSP; allow-scripts avoids noisy
    // sandbox console warnings while sandboxing keeps the opaque origin.
    assert.match(preview, /script-src 'none'/);
    assert.match(modals, /id="reader-frame"[^>]*sandbox="allow-scripts"/);
    assert.doesNotMatch(modals, /allow-same-origin/);
});
