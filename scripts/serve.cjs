const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const rawPort = process.env.PORT;
const port = rawPort && Number(rawPort) > 0 ? Number(rawPort) : 8000;

const mime = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.epub': 'application/epub+zip', '.map': 'application/json',
};

function resolveRequestPath(rawUrl) {
  let url = (rawUrl || '/').split('?')[0];
  if (url === '/') url = '/index.html';
  let decoded;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const file = path.resolve(root, decoded.replace(/^\/+/, ''));
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  return file;
}

function createServer() {
  return http.createServer((req, res) => {
    const file = resolveRequestPath(req.url);
    if (!file) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) { res.statusCode = 404; res.end('Not found'); return; }
      res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
      res.end(data);
    });
  });
}

if (require.main === module) {
  createServer().listen(port, '127.0.0.1', () => console.log('Serving on', port));
}

module.exports = { createServer, resolveRequestPath };
