import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Invariants that scripts/release.js enforces at release time, checked here
// against the real repo on every test run:
//
// 1. Every "## vX.Y.Z" heading is full semver (the release script requires it).
// 2. The newest DATED section is what package.json actually is.
// 3. If the top section is "Unreleased", it must name a version strictly
//    newer than package.json — i.e. the next release the script will cut.

const SECTION_RE = /^## v(\d+\.\d+\.\d+)\b(.*)$/gm;

async function load() {
  const versions = await readFile(new URL('../VERSIONS.md', import.meta.url), 'utf8');
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const sections = [...versions.matchAll(SECTION_RE)]
    .map((m) => ({ version: m[1], rest: m[2].trim() }));
  return { versions, pkg, sections };
}

function compareSemver(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

test('VERSIONS.md version headings use full semver', async () => {
  const { versions } = await load();
  for (const m of versions.matchAll(/^## v\S.*$/gm)) {
    assert.match(
      m[0],
      /^## v\d+\.\d+\.\d+\b/,
      `Bad version heading in VERSIONS.md: ${m[0]}`,
    );
  }
});

test('the newest dated section matches package.json', async () => {
  const { pkg, sections } = await load();
  const dated = sections.filter((s) => /\d{4}-\d{2}-\d{2}/.test(s.rest));
  assert.ok(dated.length > 0, 'VERSIONS.md has no dated (released) section');
  assert.equal(
    dated[0].version,
    pkg.version,
    `package.json is ${pkg.version} but the newest dated VERSIONS.md section is v${dated[0].version}`,
  );
});

test('an Unreleased top section names a version newer than package.json', async () => {
  const { pkg, sections } = await load();
  assert.ok(sections.length > 0, 'VERSIONS.md has no version sections');
  if (!/unreleased/i.test(sections[0].rest)) return;
  assert.ok(
    compareSemver(sections[0].version, pkg.version) > 0,
    `Unreleased section v${sections[0].version} is not newer than package.json ${pkg.version}`,
  );
});
