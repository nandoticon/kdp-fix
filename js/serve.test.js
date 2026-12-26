import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { createServer, resolveRequestPath } = require('../scripts/serve.cjs');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function request(port, requestPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: requestPath, agent: false }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
  });
}

test('resolves project files and rejects paths outside the project root', () => {
  assert.equal(resolveRequestPath('/'), path.join(root, 'index.html'));
  assert.equal(resolveRequestPath('/styles.css?v=1'), path.join(root, 'styles.css'));
  assert.equal(resolveRequestPath('/../package.json'), null);
  assert.equal(resolveRequestPath('/%2e%2e/package.json'), null);
  assert.equal(resolveRequestPath('/..%2fpackage.json'), null);
  assert.equal(resolveRequestPath('/%00'), null);
  assert.equal(resolveRequestPath('/%ZZ'), null);
});

test('serves index.html and refuses traversal requests', async t => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => new Promise(resolve => server.close(() => resolve(undefined))));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  const { port } = address;

  const index = await request(port, '/');
  assert.equal(index.status, 200);
  assert.match(index.body, /<!DOCTYPE html>/i);

  const traversal = await request(port, '/%2e%2e/package.json');
  assert.equal(traversal.status, 403);
  assert.doesNotMatch(traversal.body, /"name"\s*:/);

  const missing = await request(port, '/does-not-exist.txt');
  assert.equal(missing.status, 404);
});
