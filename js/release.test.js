import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';

const REPO_SCRIPT = path.resolve(import.meta.dirname, '..', 'scripts', 'release.js');
const createdRoots = [];

function isolatedEnv(dir, extra = {}) {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: path.join(path.dirname(dir), 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    ...extra,
  };
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: isolatedEnv(cwd) }).trim();
}

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kdp-release-'));
  createdRoots.push(root);
  const dir = path.join(root, 'repo');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(root, 'gitconfig'), '');
  git(dir, 'init', '-b', 'master');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'fixture',
    version: '1.2.3',
    type: 'module',
    scripts: { test: 'node -e "0"' },
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({
    name: 'fixture',
    version: '1.2.3',
    lockfileVersion: 3,
    packages: { '': { name: 'fixture', version: '1.2.3' } },
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'VERSIONS.md'),
    '# Changelog\n\n## v1.2.4 — Unreleased\n\n- Something real.\n');
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(REPO_SCRIPT, path.join(dir, 'scripts', 'release.js'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'initial');
  return dir;
}

function run(dir, ...args) {
  try {
    const out = execFileSync(process.execPath,
      [path.join(dir, 'scripts', 'release.js'), ...args],
      { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: isolatedEnv(dir) });
    return { code: 0, out };
  } catch (err) {
    return { code: err.status ?? 1, out: (err.stdout || '') + (err.stderr || '') };
  }
}

after(() => {
  for (const root of createdRoots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('release patch bumps version, stamps changelog, and creates an annotated tag', () => {
  const dir = makeRepo();
  const { code, out } = run(dir, 'patch');
  assert.equal(code, 0, out);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.2.4');
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
  assert.equal(lock.version, '1.2.4');
  assert.equal(lock.packages[''].version, '1.2.4');
  const changelog = fs.readFileSync(path.join(dir, 'VERSIONS.md'), 'utf8');
  assert.match(changelog, /^## v1\.2\.4 — \d{4}-\d{2}-\d{2}$/m);
  assert.doesNotMatch(changelog, /Unreleased/);
  const tags = git(dir, 'tag', '-l');
  assert.equal(tags, 'v1.2.4');
  assert.equal(git(dir, 'cat-file', '-t', 'v1.2.4'), 'tag', 'tag must be annotated');
  assert.match(git(dir, 'log', '-1', '--format=%s'), /chore: release v1\.2\.4/);
});

test('release refuses to run with a dirty working tree', () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, 'dirty.txt'), 'oops\n');
  const { code, out } = run(dir, 'patch');
  assert.notEqual(code, 0);
  assert.match(out, /working tree is not clean/);
  assert.equal(git(dir, 'tag', '-l'), '');
});

test('release refuses when the changelog has no section for the target version', () => {
  const dir = makeRepo();
  const { code, out } = run(dir, 'minor');
  assert.notEqual(code, 0);
  assert.match(out, /no "## v1\.3\.0" section/);
  assert.equal(git(dir, 'tag', '-l'), '');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '1.2.3');
});

test('release refuses when the tag already exists', () => {
  const dir = makeRepo();
  git(dir, 'tag', 'v1.2.4');
  const { code, out } = run(dir, 'patch');
  assert.notEqual(code, 0);
  assert.match(out, /tag v1\.2\.4 already exists/);
});

test('release rejects unknown targets and non-semver versions', () => {
  const dir = makeRepo();
  assert.match(run(dir, 'hotfix').out, /unknown release target/);
  assert.match(run(dir, '1.3').out, /unknown release target/);
});

test('release with an exact version re-tags without re-stamping a dated section', () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, 'VERSIONS.md'),
    '# Changelog\n\n## v1.3.0 — 2020-01-01\n\n- Ancient.\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'dated section');
  const { code, out } = run(dir, '1.3.0');
  assert.equal(code, 0, out);
  assert.equal(git(dir, 'tag', '-l'), 'v1.3.0');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '1.3.0');
});

test('dry-run changes nothing', () => {
  const dir = makeRepo();
  const { code, out } = run(dir, '--dry-run', 'patch');
  assert.equal(code, 0, out);
  assert.equal(git(dir, 'tag', '-l'), '');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '1.2.3');
  assert.match(fs.readFileSync(path.join(dir, 'VERSIONS.md'), 'utf8'), /Unreleased/);
});
