---
name: pwa-builder
description: Build or fix a Progressive Web App that works offline and installs cleanly on iPhone Safari and desktop Safari. Use for manifests, service workers, offline storage, install flow, notifications, and iOS quirks.
---

# pwa-builder

## When to use
Any task that creates or changes a PWA: manifest, service worker, offline behavior, local storage, install prompt, push or reminders, safe areas, dark theme.

## Default stack (keep it small)
- Plain HTML, CSS, and TypeScript or JS, or Vite with `vite-plugin-pwa`. No heavy frameworks unless the project already uses one.
- Storage: IndexedDB through the `idb` package. Use `localStorage` only for tiny settings.
- No backend until the app truly needs sync. Local-first is the default.

## Checklist
1. `manifest.webmanifest`: `name`, `short_name`, `start_url`, `scope`, `display: "standalone"`, `background_color`, `theme_color`, icons at 192 and 512 (plus a maskable one).
2. `<head>` essentials:
   - `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`
   - `<meta name="theme-color" content="#...">`
   - `<meta name="color-scheme" content="dark light">` (or `dark` only)
   - `<link rel="apple-touch-icon" href="/icons/apple-touch-icon-180.png">`
   - `<meta name="apple-mobile-web-app-capable" content="yes">`
3. Service worker:
   - Precache the app shell. Use stale-while-revalidate for static assets. Never cache API writes.
   - Version the cache name and delete old caches on `activate`.
   - Offer a visible "update available, reload" action. Do not force-reload silently.
4. Data safety:
   - Call `navigator.storage.persist()` after the first meaningful save.
   - Provide Export and Import of all data as one JSON file. Safari can evict storage, so backups matter.
   - Save on every change (debounced about 500 ms) and on `visibilitychange` to `hidden`. Never rely on `beforeunload` on mobile.
5. Layout and input on iOS:
   - Use `100dvh`, not `100vh`.
   - Respect safe areas: `padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)`.
   - Inputs and textareas must use `font-size: 16px` or larger, or Safari zooms in on focus.
   - Tap targets at least 44x44 px. Use `touch-action: manipulation`.
6. Dark minimal UI: CSS variables for colors, high contrast (WCAG AA minimum), no animation that cannot be disabled (`prefers-reduced-motion`), no decorative chrome.

## iOS and Safari facts (do not assume otherwise)
- There is no `beforeinstallprompt` on iOS. Show a short hint: Share, then "Add to Home Screen".
- Web Push works on iOS 16.4+ only for an installed (home screen) PWA, and the permission request must come from a user tap.
- Background sync and periodic sync are not available. Do not design around them.
- Notification sound and loudness are controlled by the OS, not the app. For reminders that must be audible and reliable, offer an `.ics` calendar file or a link that creates a native Calendar event with an alert, in addition to any web push.
- Safari may clear site data for sites not opened in a long while. Installed PWAs are safer, but still keep the JSON export.

## Verify before saying done
1. App loads with the network off (see the `webkit-mobile-e2e` skill, offline test).
2. `npx lighthouse http://localhost:PORT --only-categories=pwa,accessibility --quiet --chrome-flags="--headless"` has no blocking errors. Report only the failing audits.
3. Manifest and icons resolve (no 404s in the console).

## Do not
- Do not add a framework, state library, or analytics unless asked.
- Do not add features beyond the request. Put ideas in `.agent/IDEAS.md`.
