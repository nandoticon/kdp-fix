/// <reference lib="webworker" />
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));
const CACHE_NAME = 'kdp-fix-v11';
const APP_BASE = new URL('.', sw.registration.scope);
const LOCAL_ASSETS = [
    '',
    'index.html',
    'styles.css',
    'styles/base.css',
    'styles/layout.css',
    'styles/forms.css',
    'styles/results.css',
    'styles/utilities.css',
    'script.js',
    'js/bootstrap.js',
    'js/app.js',
    'js/ui.js',
    'js/preview.js',
    'js/converter-availability.js',
    'js/constants.js',
    'js/i18n/en.js',
    'js/i18n/pt.js',
    'js/i18n/es.js',
    'js/i18n/fr.js',
    'js/i18n/de.js',
    'js/utils.js',
    'js/epub-engine.js',
    'partials/header.html',
    'partials/workspace.html',
    'partials/overview.html',
    'partials/modals.html',
    'manifest.json',
    'icons/favicon.svg',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'icons/icon-maskable-512.png',
    'icons/apple-touch-icon.png',
    'vendor/zip.min.js',
    'vendor/FileSaver.min.js',
    'vendor/lucide.min.js',
    'vendor/fonts/inter.css',
    'vendor/fonts/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa0ZL7SUc.woff2',
    'vendor/fonts/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2',
    'vendor/fonts/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1pL7SUc.woff2',
    'vendor/fonts/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa25L7SUc.woff2',
    'vendor/fonts/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa2JL7SUc.woff2',
    'vendor/fonts/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa2ZL7SUc.woff2',
    'vendor/fonts/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa2pL7SUc.woff2'
].map(path => new URL(path, APP_BASE).href);

sw.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(LOCAL_ASSETS);
    })());
});

sw.addEventListener('message', event => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        sw.skipWaiting();
    }
});

sw.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys
            .filter(key => key.startsWith('kdp-fix-') && key !== CACHE_NAME)
            .map(key => caches.delete(key)));
        await sw.clients.claim();
    })());
});

sw.addEventListener('fetch', event => {
    if (event.request.method !== 'GET') return;
    const requestUrl = new URL(event.request.url);
    const converterApiPath = new URL('api/converter/', APP_BASE).pathname;
    if (requestUrl.origin === APP_BASE.origin && requestUrl.pathname.startsWith(converterApiPath)) return;

    event.respondWith((async () => {
        const isNavigation = event.request.mode === 'navigate';
        const cached = await caches.match(event.request);
        if (cached && !isNavigation) return cached;
        try {
            const response = await fetch(event.request);
            if (response.ok && response.type !== 'opaque') {
                const cache = await caches.open(CACHE_NAME);
                event.waitUntil(cache.put(event.request, response.clone()).catch(error => {
                    console.warn('Unable to cache response:', event.request.url, error);
                }));
            }
            return response;
        } catch (error) {
            if (cached) return cached;
            if (isNavigation) {
                const offlinePage = await caches.match(new URL('index.html', APP_BASE).href);
                if (offlinePage) return offlinePage;
            }
            throw error;
        }
    })());
});
