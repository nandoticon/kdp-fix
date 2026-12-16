#!/usr/bin/env node
// Cuts a real release. Validates the repository state, runs the tests,
// stamps the changelog date, bumps package.json (and the lockfile), commits,
// and creates an annotated git tag. Pushing the tag (git push &&
// git push --tags) triggers .github/workflows/release.yml, which creates
// the GitHub Release from the changelog section.
//
// Usage: node scripts/release.js <patch|minor|major|X.Y.Z> [--dry-run] [--no-tests]

import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(args) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
}

function fail(msg) {
  console.error(`release: ${msg}`);
  process.exit(1);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const noTests = args.includes('--no-tests');
const positional = args.filter((a) => !a.startsWith('--'));

if (positional.length !== 1) {
  fail('usage: node scripts/release.js <patch|minor|major|X.Y.Z> [--dry-run] [--no-tests]');
}
const target = positional[0];

const pkgPath = path.join(repoRoot, 'package.json');
const lockPath = path.join(repoRoot, 'package-lock.json');
const changelogPath = path.join(repoRoot, 'VERSIONS.md');

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const current = pkg.version;
if (!/^\d+\.\d+\.\d+$/.test(current)) {
  fail(`package.json version "${current}" is not plain semver X.Y.Z`);
}

// Determine the next version.
let next;
if (/^v?\d+\.\d+\.\d+$/.test(target)) {
  next = target.replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(next)) fail(`invalid version "${target}"`);
} else if (target === 'patch' || target === 'minor' || target === 'major') {
  const [X, Y, Z] = current.split('.').map(Number);
  if (target === 'major') next = `${X + 1}.0.0`;
  else if (target === 'minor') next = `${X}.${Y + 1}.0`;
  else next = `${X}.${Y}.${Z + 1}`;
} else {
  fail(`unknown release target "${target}" (expected patch, minor, major, or X.Y.Z)`);
}

// The tag must not exist yet.
if (git(['tag', '-l', `v${next}`])) {
  fail(`tag v${next} already exists`);
}

// The working tree must be clean so the release commit contains only
// release bookkeeping.
const status = git(['status', '--porcelain']);
if (status) {
  fail(`working tree is not clean:\n${status}`);
}

// The changelog must already describe this version.
const changelog = fs.readFileSync(changelogPath, 'utf8');
const headingPattern = new RegExp(`^## v${escapeRe(next)}\\b[^\\n]*`, 'm');
const headingMatch = changelog.match(headingPattern);
if (!headingMatch) {
  fail(
    `VERSIONS.md has no "## v${next}" section.\n` +
    `Add one before releasing, e.g.:\n\n## v${next} — Unreleased\n\n- <what changed>`,
  );
}
const heading = headingMatch[0];
const isUnreleased = /—\s*Unreleased\s*$/.test(heading) || /-\s*Unreleased\s*$/.test(heading);

const today = new Date().toISOString().slice(0, 10);
let updatedChangelog = changelog;
if (isUnreleased) {
  const stamped = heading.replace(/(—|-)\s*Unreleased\s*$/, `$1 ${today}`);
  updatedChangelog = changelog.replace(headingPattern, stamped);
}

const versionBumped = pkg.version !== next;
let updatedLock = null;
if (versionBumped) {
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    lock.version = next;
    if (lock.packages && lock.packages['']) lock.packages[''].version = next;
    updatedLock = lock;
  }
}

if (dryRun) {
  console.log(`release: would release v${next} (from v${current})`);
  if (isUnreleased) console.log(`release: would stamp changelog heading with ${today}`);
  if (versionBumped) console.log('release: would update package.json and package-lock.json');
  console.log('release: would run npm test, commit, and tag');
  process.exit(0);
}

// Run the test suite before touching anything.
const hasTests = typeof pkg.scripts?.test === 'string' && pkg.scripts.test.length > 0;
if (hasTests && !noTests) {
  console.log('release: running npm test');
  try {
    execSync('npm test', { cwd: repoRoot, stdio: 'inherit' });
  } catch {
    fail('tests failed; nothing was changed');
  }
} else if (!hasTests) {
  console.log('release: no test script found, skipping tests');
}

if (isUnreleased) fs.writeFileSync(changelogPath, updatedChangelog, 'utf8');
if (versionBumped) {
  pkg.version = next;
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  if (updatedLock) fs.writeFileSync(lockPath, `${JSON.stringify(updatedLock, null, 2)}\n`, 'utf8');
}

const changed = git(['status', '--porcelain']);
if (changed) {
  const toStage = ['VERSIONS.md', 'package.json'];
  if (fs.existsSync(lockPath)) toStage.push('package-lock.json');
  git(['add', '--', ...toStage]);
  git(['commit', '-m', `chore: release v${next}`]);
}
git(['tag', '-a', `v${next}`, '-m', `Release v${next}`]);

console.log(`release: tagged v${next}`);
console.log('next: git push && git push --tags  (the tag triggers the GitHub Release workflow)');
