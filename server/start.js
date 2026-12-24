import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { createDashboardApi } from './dashboard-api.js';

try { process.loadEnvFile(); } catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const api = createDashboardApi({
  ...process.env,
  ZONES_DATA_DIR: process.env.ZONES_DATA_DIR?.trim() || process.env.RAILWAY_VOLUME_MOUNT_PATH,
});
const dist = resolve('dist');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

async function serve(request, response) {
  const { pathname } = new URL(request.url, 'http://localhost');
  const index = pathname === '/' || pathname === '/index.html';
  const asset = /^\/assets\/[\w.-]+\.(?:js|css)$/.test(pathname);
  if (!index && !asset) return response.writeHead(404).end();
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return response.writeHead(405, { Allow: 'GET, HEAD' }).end();
  }
  const file = resolve(dist, index ? 'index.html' : pathname.slice(1));
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, {
    'Content-Type': `${types[extname(file)]}; charset=utf-8`,
    'Content-Length': info.size,
    'Cache-Control': index ? 'no-cache' : 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') return response.end();
  const stream = createReadStream(file);
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  stream.pipe(response);
}

const port = Number(process.env.PORT || 4173);
const server = createServer((request, response) => {
  api(request, response, () => serve(request, response)).catch(() => {
    if (response.headersSent) response.destroy();
    else response.writeHead(500).end();
  });
});
server.once('close', api.close);
server.listen(port, '0.0.0.0', () => console.log(`Market Monitor listening on port ${port}`));
