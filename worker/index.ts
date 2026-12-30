import { fileHeaders } from '../server/headers.ts';
import { errorResponse, handleTurn } from '../server/turn.ts';
import { MIN_PASSWORD, PASSWORD_USER, passwordMatches, personId, sessionCookie, sessionUser } from './access.ts';
import { CALLBACK, clearLoginCookie, finishLogin, startLogin, type ClaudeApp } from './claude-login.ts';
import { privacyPage } from './privacy.ts';
import type { Limits } from './usage.ts';

export { Usage } from './usage.ts';

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  LOGIN_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  USAGE: { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } };
  ANTHROPIC_API_KEY?: string;
  ACCESS_PASSWORD?: string;
  CLAUDE_CLIENT_ID?: string;
  CLAUDE_CLIENT_SECRET?: string;
  CONTACT?: string;
  DAILY_PER_PERSON?: string;
  DAILY_TOTAL?: string;
  MODELER_MODEL?: string;
}

interface Settings { apiKey: string; password: string | null; claude: ClaudeApp | null; contact: string; limits: Limits; secret: string }

/** 공개된 주소이므로 로그인 방법을 하나도 정하지 않았으면 열지 않는다. 열어 두면 누구나 주인의 API 요금을 쓴다. */
function settings(env: Env): Settings | null {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const password = env.ACCESS_PASSWORD && env.ACCESS_PASSWORD.length >= MIN_PASSWORD ? env.ACCESS_PASSWORD : null;
  const [clientId, clientSecret, contact] = [env.CLAUDE_CLIENT_ID?.trim(), env.CLAUDE_CLIENT_SECRET?.trim(), env.CONTACT?.trim()];
  const claude = clientId && clientSecret && contact ? { clientId, clientSecret } : null;
  if (!apiKey || (!password && !claude)) return null;
  const count = (value: string | undefined, fallback: number) => (/^\d{1,9}$/.test(value?.trim() ?? '') ? Number(value) : fallback);
  return {
    apiKey, password, claude, contact: contact ?? '',
    limits: { person: count(env.DAILY_PER_PERSON, 40), total: count(env.DAILY_TOTAL, 200) },
    secret: [password, apiKey, claude?.clientSecret].join('\n'),
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      url.protocol = 'https:';
      return Response.redirect(url.href, 301);
    }
    if (url.pathname.startsWith('/api/')) return api(request, url, env);
    if (url.pathname.startsWith('/auth/')) return auth(request, url, env);
    const set = url.pathname === '/privacy' ? settings(env) : null;
    const file = set?.claude
      ? new Response(privacyPage(set.contact, set.limits.person), { headers: { 'content-type': 'text/html; charset=utf-8' } })
      : await env.ASSETS.fetch(request);
    const response = new Response(file.body, file);
    for (const [name, value] of Object.entries(fileHeaders(url.pathname))) response.headers.set(name, value);
    return response;
  },
};

const tooMany = async (request: Request, env: Env) =>
  !(await env.LOGIN_LIMIT.limit({ key: request.headers.get('cf-connecting-ip') ?? 'unknown' })).success;

/** Claude 로그인. 주소를 직접 여는 요청이라 api()와 달리 Origin이 없고, 결과는 화면으로 돌려보낸다. */
async function auth(request: Request, url: URL, env: Env): Promise<Response> {
  const set = settings(env);
  const back = (result: 'ok' | 'failed', ...cookies: string[]) => {
    const headers = new Headers({ location: `/?login=${result}`, 'cache-control': 'no-store' });
    for (const cookie of [clearLoginCookie, ...cookies]) headers.append('set-cookie', cookie);
    return new Response(null, { status: 303, headers });
  };
  if (request.method !== 'GET' || !set?.claude) return back('failed');
  if (url.pathname === '/auth/claude') return startLogin(set.claude, url.origin);
  if (url.pathname !== CALLBACK || (await tooMany(request, env))) return back('failed');
  try {
    const sub = await finishLogin(set.claude, url, request.headers.get('cookie'));
    return back('ok', await sessionCookie(await personId(sub, set.claude.clientSecret), set.secret));
  } catch (error) {
    console.error('[claude login]', error instanceof Error ? error.message : error);
    return back('failed');
  }
}

async function api(request: Request, url: URL, env: Env): Promise<Response> {
  const set = settings(env);
  // 어떤 로그인을 보여 줄지 화면이 묻는다. 같은 사이트의 GET에는 Origin이 붙지 않는다.
  if (url.pathname === '/api/login' && request.method === 'GET') {
    return Response.json({ password: !!set?.password, claude: !!set?.claude }, { headers: { 'cache-control': 'no-store' } });
  }
  if (request.headers.get('origin') !== url.origin) return errorResponse(403, 'invalid_request_error', 'same origin only');
  if (!set) {
    return errorResponse(503, 'setup_required', `Set ANTHROPIC_API_KEY and either ACCESS_PASSWORD (at least ${MIN_PASSWORD} characters) or CLAUDE_CLIENT_ID, CLAUDE_CLIENT_SECRET and CONTACT.`);
  }

  if (url.pathname === '/api/login' && request.method === 'POST') {
    if (await tooMany(request, env)) return errorResponse(429, 'rate_limit_error', 'too many attempts');
    const body = (await request.json().catch(() => null)) as { password?: unknown } | null;
    if (!set.password || typeof body?.password !== 'string' || !(await passwordMatches(body.password, set.password))) {
      return errorResponse(401, 'login_required', 'wrong password');
    }
    return new Response(null, { status: 204, headers: { 'set-cookie': await sessionCookie(PASSWORD_USER, set.secret) } });
  }
  if (url.pathname === '/api/turn') {
    const user = await sessionUser(request.headers.get('cookie'), set.secret);
    if (!user) return errorResponse(401, 'login_required', 'login required');
    // 비밀번호는 주인이 직접 알려 준 사람만 알므로 세지 않는다.
    if (user !== PASSWORD_USER) {
      const usage = env.USAGE.get(env.USAGE.idFromName('all'));
      const answer = await usage.fetch(new Request('https://usage/', { method: 'POST', body: JSON.stringify({ user, limits: set.limits }) }));
      const { allowed } = (await answer.json()) as { allowed: boolean };
      if (!allowed) return errorResponse(429, 'daily_limit', 'daily limit reached');
    }
    return handleTurn(request, { apiKey: set.apiKey, model: env.MODELER_MODEL });
  }
  return errorResponse(404, 'not_found_error', 'not found');
}
