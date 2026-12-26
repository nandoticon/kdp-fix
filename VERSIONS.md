# Changelog

All notable changes to this project are documented in this file.

Versions follow [semantic versioning](https://semver.org). A version is only
real when it has an annotated git tag (`vX.Y.Z`) and a matching GitHub
Release. Use `npm run release -- <patch|minor|major>` to cut one; it checks
this file, runs the tests, bumps `package.json`, and creates the tag.

## v2.4.1 — 2026-12-26

- Bound EPUB zip extraction with a per-entry expansion budget so a single
  entry cannot allocate past the 512 MiB limit while streaming.
- Add `BoundedZipBlobReader` and `ZipExpansionBudget` to pace compressed
  reads against the uncompressed budget.
- Restore the default zip chunk size after a bounded read completes.
- Harden tests: offline service-worker readiness, cover-update race gating,
  zip-bomb bounds, isolated git config, and converter-slot reset.

## v2.4.0 — 2026-12-16

- Route the Vercel deployment through the converter container and improve
  the ebook conversion UX, including a full-width upload workspace.
- Review fixes: complete i18n key coverage, offline cache corrections,
  Subresource Integrity hashes, security headers, and header layout.
- UI overhaul: centered layout, smoother motion, accessible modals, and a
  fix for the blank EPUB preview (the frame now loads after the modal shows).
- Bundle the Inter font locally so the UI no longer depends on a CDN.
- GitHub Actions CI: unit tests, backend tests, Playwright E2E, and a
  Vercel container smoke test that verifies the service-worker cache was
  stamped for the build.
- Service-worker cache name is now stamped from the actual git revision at
  build time instead of a hand-edited constant.

## v2.3.0 — 2026-10-14

- Add optional conversions between EPUB, MOBI, and AZW3 using Calibre in a
  Vercel container, with a converter health endpoint.
- Keep EPUB repair local and offline; explicitly disclose that conversion
  uploads the selected book to Vercel.
- Limit conversion input and output to 4 MiB, cap conversion time, validate
  file signatures, and remove temporary files after each request.
- Add conversion mode, target selection, and per-file download results.

## v2.2.0 — 2026-10-14

- Reject unsupported or malformed text encodings instead of silently falling
  back to UTF-8 and altering book content.
- Validate cover image signatures and reject file types that do not match
  their contents.
- Add a clear-results action that closes previews, revokes cover object
  URLs, and releases processed book data.
- Correct the wide-screen layout so the status, controls, and results flow
  together in one results panel.
- Add regression coverage for strict encoding and image-signature validation.

## Earlier history (untagged)

Before v2.2.0 this project had no tags and no GitHub Releases, and the
version number was not enforced anywhere. For the record:

- 2026-02-03 — modular ES module application, service-worker-based offline
  caching (PWA), English/Portuguese/Spanish translations, light and dark
  themes, and project reorganization. `package.json` was introduced at
  1.0.0 in this rework and later jumped to 2.2.0.
- 2022–2023 (upstream) — batch processing, metadata and encoding fixes;
  the last commit message of that era self-identified as "Version 1.3".
