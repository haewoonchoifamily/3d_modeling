import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { streamTurn } from './turn.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist');
const DEV = process.argv.includes('--dev');
const PORT = Number(process.env.PORT) || 5173;
const MAX_BODY = 32 * 1024 * 1024; // Claude API의 요청 크기 한도

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml',
};
const PAGE_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// AI가 쓴 코드를 실행하는 Worker에만 코드 평가를 허용한다.
const WORKER_CSP = "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'self'";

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
  if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) {
    res.writeHead(405).end();
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) {
      res.writeHead(413, { connection: 'close' }).end();
      return;
    }
    chunks.push(chunk);
  }
  let messages: unknown;
  try {
    messages = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.messages;
  } catch { /* 아래에서 400 */ }
  if (!Array.isArray(messages) || !messages.length) {
    res.writeHead(400).end();
    return;
  }

  const abort = new AbortController();
  res.on('close', () => abort.abort());
  res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
  // 요청마다 만들어야 서버를 켠 뒤에 한 로그인도 반영된다.
  for await (const event of streamTurn(new Anthropic(), messages, abort.signal)) {
    res.write(JSON.stringify(event) + '\n');
  }
  res.end();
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
    'content-security-policy': /\/worker-[^/]*\.js$/.test(path) ? WORKER_CSP : PAGE_CSP,
    'x-content-type-options': 'nosniff',
    'cache-control': path.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`포트 ${PORT}이(가) 이미 쓰이고 있습니다. 다른 포트로 실행하세요: PORT=5174 npm start`);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => console.log(`\n  대화형 3D 모델러: http://localhost:${PORT}\n`));
