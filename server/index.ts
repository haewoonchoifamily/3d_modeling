import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { fileHeaders } from './headers.ts';
import { handleTurn } from './turn.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist');
const DEV = process.argv.includes('--dev');
const PORT = Number(process.env.PORT) || 5173;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml',
};

const vite = DEV
  ? await (await import('vite')).createServer({ root: ROOT, server: { middlewareMode: true }, appType: 'spa' })
  : null;

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});

async function handle(req: IncomingMessage, res: ServerResponse) {
  // 다른 웹사이트가 이 서버를 통해 API 키를 쓰지 못하게, 이 컴퓨터에서 연 화면의 요청만 받는다.
  const host = req.headers.host ?? '';
  const origin = req.headers.origin;
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) || (origin && origin !== `http://${host}`)) {
    res.writeHead(403).end();
    return;
  }
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (path === '/api/turn') return turn(req, res);
  if (vite) return void vite.middlewares(req, res);
  return serveFile(path, res);
}

async function turn(req: IncomingMessage, res: ServerResponse) {
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const request = new Request(`http://localhost${req.url}`, {
    method: req.method,
    headers: { 'content-type': req.headers['content-type'] ?? '', 'content-length': req.headers['content-length'] ?? '0' },
    ...(req.method === 'POST' ? { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } : {}),
  } as RequestInit);
  const response = await handleTurn(request, { model: process.env.MODELER_MODEL, signal: abort.signal });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) return void res.end();
  await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), res).catch(() => {
    res.destroy(); // 브라우저가 중단했거나 Claude와의 연결이 끊겼다.
  });
}

async function serveFile(path: string, res: ServerResponse) {
  let file: string;
  try {
    file = normalize(join(DIST, decodeURIComponent(path === '/' ? '/index.html' : path)));
  } catch {
    res.writeHead(400).end();
    return;
  }
  const info = file.startsWith(DIST + sep) ? await stat(file).catch(() => null) : null;
  if (!info?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    'content-length': info.size,
    ...fileHeaders(path),
  });
  createReadStream(file).pipe(res);
}

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`포트 ${PORT}이(가) 이미 쓰이고 있습니다. 다른 포트로 실행하세요: PORT=5174 npm start`);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => console.log(`\n  대화형 3D 모델러: http://localhost:${PORT}\n`));
