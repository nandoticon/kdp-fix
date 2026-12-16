import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const swPath = path.join(repoRoot, 'sw.js');

let version;
try {
  version = execSync('git rev-parse --short HEAD', { cwd: repoRoot }).toString().trim();
} catch {
  version = `local-${Date.now()}`;
}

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
