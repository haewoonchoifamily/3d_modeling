const PAGE_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// AI가 쓴 코드를 실행하는 Worker에만 코드 평가를 허용한다.
const WORKER_CSP = "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'self'";

/** 화면 파일에 붙이는 보안·캐시 헤더 */
export function fileHeaders(path: string): Record<string, string> {
  return {
    'content-security-policy': /\/worker-[^/]*\.js$/.test(path) ? WORKER_CSP : PAGE_CSP,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  };
}
