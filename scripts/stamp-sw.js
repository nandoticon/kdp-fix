import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
// Optional argument allows stamping an arbitrary sw.js (used by tests and CI).
const swPath = process.argv[2] ? path.resolve(process.argv[2]) : path.join(repoRoot, 'sw.js');

function resolveVersion() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: repoRoot }).toString().trim();
  } catch {
    // Fall back to CI-provided commit info (Vercel, GitHub Actions) before the timestamp.
    const ciSha = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || '';
    if (ciSha) return ciSha.slice(0, 7);
    return `local-${Date.now()}`;
  }
}

const version = resolveVersion();

const cacheName = `kdp-fix-${version}`;
const original = fs.readFileSync(swPath, 'utf8');
const pattern = /const CACHE_NAME = '[^']*';/;

if (!pattern.test(original)) {
  console.error('Unexpected sw.js content: CACHE_NAME declaration not found.');
  process.exit(1);
}

const updated = original.replace(pattern, `const CACHE_NAME = '${cacheName}';`);
if (updated !== original) {
  fs.writeFileSync(swPath, updated);
}

console.log(`Stamped CACHE_NAME to ${cacheName}${updated === original ? ' (already stamped)' : ''}`);
