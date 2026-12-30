import { fileHeaders } from '../server/headers.ts';
import { errorResponse, handleTurn } from '../server/turn.ts';
import { hasSession, MIN_PASSWORD, passwordMatches, sessionCookie } from './access.ts';

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  LOGIN_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  ANTHROPIC_API_KEY?: string;
  ACCESS_PASSWORD?: string;
  MODELER_MODEL?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      url.protocol = 'https:';
      return Response.redirect(url.href, 301);
    }
    if (url.pathname.startsWith('/api/')) return api(request, url, env);
    const file = await env.ASSETS.fetch(request);
    const response = new Response(file.body, file);
    for (const [name, value] of Object.entries(fileHeaders(url.pathname))) response.headers.set(name, value);
    return response;
  },
};

async function api(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.headers.get('origin') !== url.origin) return errorResponse(403, 'invalid_request_error', 'same origin only');
  const { ANTHROPIC_API_KEY: apiKey, ACCESS_PASSWORD: password } = env;
  // 공개된 주소이므로 비밀번호를 정하지 않았으면 열지 않는다. 열어 두면 누구나 주인의 API 요금을 쓴다.
  if (!apiKey || !password || password.length < MIN_PASSWORD) {
    return errorResponse(503, 'setup_required', `Set the secrets ANTHROPIC_API_KEY and ACCESS_PASSWORD (at least ${MIN_PASSWORD} characters).`);
  }
  const secret = `${password}\n${apiKey}`;

  if (url.pathname === '/api/login' && request.method === 'POST') {
    const { success } = await env.LOGIN_LIMIT.limit({ key: request.headers.get('cf-connecting-ip') ?? 'unknown' });
    if (!success) return errorResponse(429, 'rate_limit_error', 'too many attempts');
    const body = (await request.json().catch(() => null)) as { password?: unknown } | null;
    if (typeof body?.password !== 'string' || !(await passwordMatches(body.password, password))) {
      return errorResponse(401, 'login_required', 'wrong password');
    }
    return new Response(null, { status: 204, headers: { 'set-cookie': await sessionCookie(secret) } });
  }
  if (url.pathname === '/api/turn') {
    if (!(await hasSession(request.headers.get('cookie'), secret))) return errorResponse(401, 'login_required', 'login required');
    return handleTurn(request, { apiKey, model: env.MODELER_MODEL });
  }
  return errorResponse(404, 'not_found_error', 'not found');
}
