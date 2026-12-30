import { readCookie } from './access.ts';

/**
 * Sign in with Claude (OpenID Connect, PKCE). 누구인지만 확인하며, 그 사람의 Claude 사용량을 쓰지는 못한다.
 * https://platform.claude.com/docs/en/manage-claude/oauth-apps/sign-in-with-claude-flow
 */
const AUTHORIZE = 'https://auth.claude.com/oauth/authorize';
const TOKEN = 'https://auth.claude.com/v1/oauth/token';
const KEYS = 'https://identity.anthropic.com/users/jwks.json';
const ISSUER = 'https://identity.anthropic.com/users';

const COOKIE = '__Host-claude-login';
const ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Lax'; // Claude에서 돌아올 때도 와야 하므로 Strict는 안 된다.
export const CALLBACK = '/auth/claude/callback';

export interface ClaudeApp { clientId: string; clientSecret: string }

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const fromBase64url = (s: string) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const fromJson = (s: string) => JSON.parse(new TextDecoder().decode(fromBase64url(s))) as Record<string, unknown>;
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

/** Claude의 로그인 화면으로 보낸다. */
export async function startLogin(app: ClaudeApp, origin: string): Promise<Response> {
  const [state, nonce, verifier] = [random(), random(), random()];
  const challenge = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: app.clientId,
    redirect_uri: origin + CALLBACK,
    scope: 'openid', // 이름과 이메일은 쓰지 않으므로 요청하지 않는다.
    state,
    nonce,
    code_challenge: base64url(challenge),
    code_challenge_method: 'S256',
  });
  return new Response(null, {
    status: 302,
    headers: {
      location: `${AUTHORIZE}?${query}`,
      'set-cookie': `${COOKIE}=${state}.${nonce}.${verifier}; Max-Age=600; ${ATTRIBUTES}`,
      'cache-control': 'no-store',
    },
  });
}

export const clearLoginCookie = `${COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;

/** 돌아온 요청을 확인하고, 이 앱에서 그 사람을 가리키는 식별자(sub)를 돌려준다. 하나라도 어긋나면 던진다. */
export async function finishLogin(app: ClaudeApp, url: URL, cookies: string | null, now = Date.now()): Promise<string> {
  const [state, nonce, verifier] = readCookie(cookies, COOKIE)?.split('.') ?? [];
  if (!state || !nonce || !verifier || url.searchParams.get('state') !== state) throw new Error('state does not match');
  if (url.searchParams.get('iss') !== ISSUER) throw new Error('iss does not match');
  const error = url.searchParams.get('error');
  if (error) throw new Error(`refused: ${error.slice(0, 100)}`);
  const code = url.searchParams.get('code');
  if (!code) throw new Error('code is missing');

  const token = await getJson(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: url.origin + CALLBACK,
      client_id: app.clientId,
      client_secret: app.clientSecret,
    }),
  });
  if (typeof token.id_token !== 'string') throw new Error('id_token is missing');
  return verifyIdToken(token.id_token, { clientId: app.clientId, nonce, now });
}

async function verifyIdToken(token: string, expected: { clientId: string; nonce: string; now: number }): Promise<string> {
  const [header, payload, signature, extra] = token.split('.');
  if (!header || !payload || !signature || extra !== undefined) throw new Error('id_token is malformed');
  const { alg, kid } = fromJson(header);
  if (alg !== 'ES256') throw new Error('unexpected signing algorithm'); // 토큰이 스스로 고른 방식은 믿지 않는다.
  const { keys } = (await getJson(KEYS)) as { keys?: (JsonWebKey & { kid?: string })[] };
  const jwk = keys?.find((k) => k.kid === kid && k.kty === 'EC' && k.crv === 'P-256');
  if (!jwk) throw new Error('signing key not found');
  const key = await crypto.subtle.importKey(
    'jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
  );
  const signed = new TextEncoder().encode(`${header}.${payload}`);
  if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64url(signature), signed))) throw new Error('signature is invalid');

  const claims = fromJson(payload);
  if (claims.iss !== ISSUER) throw new Error('issuer does not match');
  if (claims.aud !== expected.clientId) throw new Error('audience does not match');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= expected.now) throw new Error('id_token has expired');
  if (claims.nonce !== expected.nonce) throw new Error('nonce does not match');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('sub is missing');
  return claims.sub;
}

async function getJson(url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    // 오류 이름만 남긴다. 본문을 통째로 기록하면 코드가 로그에 남을 수 있다.
    const { error } = (await response.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(`${new URL(url).pathname}: ${response.status}${typeof error === 'string' ? ` ${error.slice(0, 100)}` : ''}`);
  }
  return (await response.json()) as Record<string, unknown>;
}
