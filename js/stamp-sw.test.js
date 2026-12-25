import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'stamp-sw.js');

function makeTempSw(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stamp-sw-'));
  const file = path.join(dir, 'sw.js');
  fs.writeFileSync(file, content);
  return { dir, file };
}

function stamp(swPath, env = {}) {
  return execFileSync(process.execPath, [scriptPath, swPath], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

after(() => {
  for (const entry of fs.readdirSync(os.tmpdir())) {
    if (entry.startsWith('stamp-sw-')) {
      fs.rmSync(path.join(os.tmpdir(), entry), { recursive: true, force: true });
    }
  }
});

test('stamps CACHE_NAME in the given sw.js and keeps the rest intact', () => {
  const original = "const CACHE_NAME = 'kdp-fix-v10';\nconst rest = 42;\n";
  const { file } = makeTempSw(original);
  const output = stamp(file);
  const updated = fs.readFileSync(file, 'utf8');
  assert.match(updated, /const CACHE_NAME = 'kdp-fix-[\w.-]+';/);
  assert.match(updated, /const rest = 42;/);
  assert.match(output, /Stamped CACHE_NAME/);
});

test('is idempotent when the cache name is already stamped', () => {
  const original = "const CACHE_NAME = 'kdp-fix-abc1234';\n";
  const { file } = makeTempSw(original);
  // Pin the version via the CI-SHA fallback so both runs resolve identically.
  const env = {
    GIT_DIR: path.join(os.tmpdir(), 'stamp-sw-missing-git'),
    VERCEL_GIT_COMMIT_SHA: 'abc1234ffffffffffffffffffff',
  };
  stamp(file, env);
  const output = stamp(file, env);
  assert.match(output, /already stamped/);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('uses VERCEL_GIT_COMMIT_SHA when git is unavailable', () => {
  const { file } = makeTempSw("const CACHE_NAME = 'kdp-fix-v10';\n");
  // Point cwd-independent git lookup at a nonexistent repo by running from a temp dir.
  const output = execFileSync(process.execPath, [scriptPath, file], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_DIR: path.join(os.tmpdir(), 'stamp-sw-missing-git'),
      VERCEL_GIT_COMMIT_SHA: 'deadbeefcafe1234567890',
    },
  });
  assert.match(output, /kdp-fix-deadbee/);
  assert.match(fs.readFileSync(file, 'utf8'), /const CACHE_NAME = 'kdp-fix-deadbee';/);
});

test('fails with a clear error when the CACHE_NAME declaration is missing', () => {
  const { file } = makeTempSw('const SOMETHING_ELSE = 1;\n');
  assert.throws(
    () => stamp(file),
    (error) => {
      const err = /** @type {any} */ (error);
      assert.equal(err.status, 1);
      assert.match(String(err.stderr ?? err.message), /CACHE_NAME declaration not found/);
      return true;
    },
  );
  assert.equal(fs.readFileSync(file, 'utf8'), 'const SOMETHING_ELSE = 1;\n');
});

