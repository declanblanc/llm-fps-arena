import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.glb': 'model/gltf-binary',
  '.hdr': 'application/octet-stream',
  '.woff2': 'font/woff2',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt', '.md', '.glb', '.hdr']);
const MIN_COMPRESS_BYTES = 1024;

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
const ENCODERS = {
  br: (data) => brotli(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }),
  gzip: (data) => gzip(data, { level: 9 }),
};

const compressed = new Map();

function compress(file, version, encoding) {
  const key = `${encoding}:${file}`;
  const hit = compressed.get(key);
  if (hit?.version === version) return hit.data;
  const data = fs.readFile(file).then(ENCODERS[encoding]);
  compressed.set(key, { version, data });
  data.catch(() => compressed.delete(key));
  return data;
}

function pickEncoding(req, ext, size) {
  if (!COMPRESSIBLE.has(ext) || size < MIN_COMPRESS_BYTES) return null;
  const accepted = String(req.headers['accept-encoding'] || '');
  return Object.keys(ENCODERS).find((name) => new RegExp(`\\b${name}\\b`).test(accepted)) ?? null;
}

export async function serveStatic(req, res, baseDir, relPath, { maxAge = 0, onMissing } = {}) {
  const file = path.join(baseDir, path.normalize(relPath));
  if (!file.startsWith(baseDir + path.sep)) return res.writeHead(403).end();
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw new Error('not a file');
    const ext = path.extname(file);
    const encoding = pickEncoding(req, ext, stat.size);
    const version = `${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}`;
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-cache',
      ETag: `W/"${version}"`,
      Vary: 'Accept-Encoding',
    };
    if (req.headers['if-none-match'] === headers.ETag) return res.writeHead(304, headers).end();
    if (encoding) headers['Content-Encoding'] = encoding;
    const data = await (encoding ? compress(file, version, encoding) : fs.readFile(file));
    headers['Content-Length'] = data.length;
    res.writeHead(200, headers).end(req.method === 'HEAD' ? undefined : data);
  } catch {
    if (onMissing) return onMissing();
    res.writeHead(404).end('not found');
  }
}
