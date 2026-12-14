const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const swPath = path.join(__dirname, '..', 'sw.js');
let version = 'dev';
try {
  version = execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..') }).toString().trim();
} catch (error) {
  version = `local-${Date.now()}`;
}

let content = fs.readFileSync(swPath, 'utf8');
content = content.replace(/const CACHE_NAME = '[^']*';/, `const CACHE_NAME = 'kdp-fix-${version}';`);
fs.writeFileSync(swPath, content);
console.log(`Stamped CACHE_NAME to kdp-fix-${version}`);