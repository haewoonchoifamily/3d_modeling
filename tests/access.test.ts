import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import worker from '../worker/index.ts';
import { passwordMatches, sessionCookie, sessionUser } from '../worker/access.ts';
import { Usage } from '../worker/usage.ts';

const PASSWORD = 'correct horse battery';
/** 메모리에 저장하는 Usage 객체 하나 */
function usageStore() {
  const data = new Map<string, unknown>();
  const alarms: number[] = [];
  const usage = new Usage({ storage: {
    get: async <T,>(k: string) => structuredClone(data.get(k)) as T | undefined,
    put: async (k, v) => void data.set(k, structuredClone(v)),
    setAlarm: async (t) => void alarms.push(t),
    deleteAll: async () => data.clear(),
  } });
  return { usage, data, alarms, binding: { idFromName: (n: string) => n, get: () => usage } };
}
const env = (over = {}) => ({
  USAGE: usageStore().binding,
  ASSETS: { fetch: async () => new Response('file') },
  LOGIN_LIMIT: { limit: async () => ({ success: true }) },
  ANTHROPIC_API_KEY: 'k', ACCESS_PASSWORD: PASSWORD, ...over,
});
const post = (path: string, body: unknown, headers = {}) => new Request(`https://m.test${path}`, {
  method: 'POST', body: JSON.stringify(body), headers: { origin: 'https://m.test', 'content-type': 'application/json', ...headers },
});
const cookieValue = (setCookie: string) => setCookie.split(';')[0]!;

it('비밀번호를 비교한다', async () => {
  expect(await passwordMatches(PASSWORD, PASSWORD)).toBe(true);
  for (const wrong of ['', 'x', PASSWORD + ' ']) expect(await passwordMatches(wrong, PASSWORD)).toBe(false);
});

it('로그인 표시는 위조·만료·비밀번호 변경에 무효가 된다', async () => {
  const person = 'a'.repeat(32);
  const cookie = cookieValue(await sessionCookie(person, 's', 0));
  expect(await sessionUser(`a=b; ${cookie}`, 's', 1)).toBe(person);
  expect(await sessionUser(cookieValue(await sessionCookie('password', 's', 0)), 's', 1)).toBe('password');
  expect(await sessionUser(cookie, 'changed', 1)).toBe(null);
  expect(await sessionUser(cookie, 's', 31 * 86_400_000)).toBe(null);
  expect(await sessionUser(cookie.replace(/=\d+/, '=9999999999999'), 's', 1)).toBe(null);
  expect(await sessionUser(cookie.replace(person, 'password'), 's', 1)).toBe(null);
  for (const bad of [null, '', '__Host-session=', '__Host-session=1.zz']) expect(await sessionUser(bad, 's', 0)).toBe(null);
});

it('로그인하지 않으면 Claude를 부를 수 없다', async () => {
  expect((await worker.fetch(post('/api/turn', { messages: [{}] }), env())).status).toBe(401);
});

it('비밀번호가 없거나 짧으면 아예 열지 않는다', async () => {
  for (const ACCESS_PASSWORD of [undefined, '', 'short']) {
    const response = await worker.fetch(post('/api/login', { password: ACCESS_PASSWORD ?? '' }), env({ ACCESS_PASSWORD }));
    expect(response.status).toBe(503);
  }
});

it('로그인: 성공·실패·시도 제한·다른 사이트', async () => {
  const ok = await worker.fetch(post('/api/login', { password: PASSWORD }), env());
  expect(ok.status).toBe(204);
  expect(ok.headers.get('set-cookie')).toMatch(/HttpOnly; Secure; SameSite=Strict/);
  const cookie = cookieValue(ok.headers.get('set-cookie')!);
  // 로그인이 통하면 다음 검사(빈 대화는 400)까지 간다.
  expect((await worker.fetch(post('/api/turn', { messages: [] }, { cookie }), env())).status).toBe(400);
  expect((await worker.fetch(post('/api/login', { password: 'no' }), env())).status).toBe(401);
  expect((await worker.fetch(post('/api/login', null), env())).status).toBe(401);
  expect((await worker.fetch(post('/api/login', { password: PASSWORD }), env({ LOGIN_LIMIT: { limit: async () => ({ success: false }) } }))).status).toBe(429);
  expect((await worker.fetch(post('/api/login', { password: PASSWORD }, { origin: 'https://evil.test' }), env())).status).toBe(403);
});

it('http로 열면 https로 보낸다', async () => {
  const response = await worker.fetch(new Request('http://m.test/a'), env());
  expect([response.status, response.headers.get('location')]).toEqual([301, 'https://m.test/a']);
});

// ── Claude 로그인 ─────────────────────────────────────

const claudeEnv = (over = {}) => env({ ACCESS_PASSWORD: undefined, CLAUDE_CLIENT_ID: 'clid_1', CLAUDE_CLIENT_SECRET: 'shh', CONTACT: 'me <b>', ...over });
const ISSUER = 'https://identity.anthropic.com/users';
const b64 = (v: string | ArrayBuffer) => Buffer.from(v as string).toString('base64url');
let keys: CryptoKeyPair;
let strangerKeys: CryptoKeyPair;
beforeAll(async () => {
  const make = () => crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;
  [keys, strangerKeys] = [await make(), await make()];
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

interface Twist { claims?: object; header?: object; signer?: () => CryptoKeyPair; query?: Record<string, string | null>; cookie?: string; tokenStatus?: number; env?: object }
/** 로그인 버튼을 누른 때부터 돌아올 때까지. twist로 한 군데씩 어긋나게 한다. */
async function signIn(twist: Twist = {}) {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const e = claudeEnv(twist.env);
  const start = await worker.fetch(new Request('https://m.test/auth/claude'), e);
  const asked = new URL(start.headers.get('location')!).searchParams;
  let exchanged: Record<string, string> | undefined;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://identity.anthropic.com/users/jwks.json') {
      return Response.json({ keys: [{ ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'k1', alg: 'ES256' }] });
    }
    expect(url).toBe('https://auth.claude.com/v1/oauth/token');
    exchanged = JSON.parse(init.body as string);
    if (twist.tokenStatus) return Response.json({ error: 'invalid_grant' }, { status: twist.tokenStatus });
    const now = Math.floor(Date.now() / 1000);
    const head = b64(JSON.stringify({ alg: 'ES256', kid: 'k1', ...twist.header }));
    const body = b64(JSON.stringify({ iss: ISSUER, aud: 'clid_1', sub: 'person-1', nonce: asked.get('nonce'), iat: now, exp: now + 600, ...twist.claims }));
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, (twist.signer?.() ?? keys).privateKey, Buffer.from(`${head}.${body}`));
    return Response.json({ access_token: 'x', id_token: `${head}.${body}.${b64(signature)}` });
  });
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries({ code: 'c0de', iss: ISSUER, state: asked.get('state'), ...twist.query })) if (v !== null) query.set(k, v);
  const back = await worker.fetch(new Request(`https://m.test/auth/claude/callback?${query}`, {
    headers: { cookie: twist.cookie ?? cookieValue(start.headers.get('set-cookie')!) },
  }), e);
  const session = back.headers.getSetCookie().find((c) => c.startsWith('__Host-session='));
  return { start, asked, exchanged, back, session, e };
}

it('Claude 로그인: 식별자만 요청하고, 돌아오면 대화할 수 있다', async () => {
  const { start, asked, exchanged, back, session, e } = await signIn();
  expect(start.status).toBe(302);
  expect(start.headers.get('location')).toMatch(/^https:\/\/auth\.claude\.com\/oauth\/authorize\?/);
  expect(start.headers.get('set-cookie')).toMatch(/HttpOnly; Secure; SameSite=Lax/);
  expect(Object.fromEntries(asked)).toMatchObject({
    response_type: 'code', client_id: 'clid_1', redirect_uri: 'https://m.test/auth/claude/callback', scope: 'openid', code_challenge_method: 'S256',
  });
  expect(exchanged).toMatchObject({ grant_type: 'authorization_code', code: 'c0de', client_id: 'clid_1', client_secret: 'shh', redirect_uri: asked.get('redirect_uri') });
  const challenge = b64(await crypto.subtle.digest('SHA-256', Buffer.from(exchanged!.code_verifier!)));
  expect(asked.get('code_challenge')).toBe(challenge);
  expect([back.status, back.headers.get('location')]).toEqual([303, '/?login=ok']);
  expect(back.headers.getSetCookie()[0]).toMatch(/^__Host-claude-login=; Max-Age=0/);
  expect(session).not.toContain('person-1');
  expect((await worker.fetch(post('/api/turn', { messages: [] }, { cookie: cookieValue(session!) }), e)).status).toBe(400);
});

it.each<[string, Twist]>([
  ['거절', { query: { code: null, error: 'access_denied' } }],
  ['다른 state', { query: { state: 'forged' } }],
  ['state 없음', { query: { state: null } }],
  ['쿠키 없음', { cookie: '' }],
  ['다른 iss', { query: { iss: 'https://evil.test' } }],
  ['iss 없음', { query: { iss: null } }],
  ['교환 실패', { tokenStatus: 400 }],
  ['다른 앱의 토큰', { claims: { aud: 'clid_2' } }],
  ['다른 발급자', { claims: { iss: 'https://evil.test' } }],
  ['다른 nonce', { claims: { nonce: 'x' } }],
  ['만료된 토큰', { claims: { exp: 1 } }],
  ['sub 없음', { claims: { sub: undefined } }],
  ['남의 서명', { signer: () => strangerKeys }],
  ['서명 없는 방식', { header: { alg: 'none' } }],
  ['모르는 키', { header: { kid: 'k2' } }],
  ['시도 제한', { env: { LOGIN_LIMIT: { limit: async () => ({ success: false }) } } }],
])('Claude 로그인을 받아들이지 않는다: %s', async (_name, twist) => {
  const { back, session } = await signIn(twist);
  expect(back.headers.get('location')).toBe('/?login=failed');
  expect(session).toBeUndefined();
});

it('설정한 로그인만 열리고, 설정이 모자라면 Claude 로그인을 열지 않는다', async () => {
  const methods = async (e: ReturnType<typeof env>) => (await worker.fetch(new Request('https://m.test/api/login'), e)).json();
  expect(await methods(env())).toEqual({ password: true, claude: false });
  expect(await methods(claudeEnv())).toEqual({ password: false, claude: true });
  expect(await methods(claudeEnv({ ACCESS_PASSWORD: PASSWORD }))).toEqual({ password: true, claude: true });
  for (const missing of ['CLAUDE_CLIENT_ID', 'CLAUDE_CLIENT_SECRET', 'CONTACT', 'ANTHROPIC_API_KEY']) {
    const e = claudeEnv({ [missing]: undefined });
    expect(await methods(e)).toEqual({ password: false, claude: false });
    expect((await worker.fetch(post('/api/turn', { messages: [{}] }), e)).status).toBe(503);
    expect((await worker.fetch(new Request('https://m.test/auth/claude'), e)).headers.get('location')).toBe('/?login=failed');
  }
  // 비밀번호를 정하지 않았으면 어떤 비밀번호도 통하지 않는다.
  for (const password of ['', 'null', 'undefined']) expect((await worker.fetch(post('/api/login', { password }), claudeEnv())).status).toBe(401);
});

it('개인정보 처리방침에 연락처를 안전하게 넣는다', async () => {
  const page = await worker.fetch(new Request('https://m.test/privacy'), claudeEnv());
  expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
  const html = await page.text();
  expect(html).toContain('me &#60;b&#62;');
  expect(html).toContain('하루에 Claude를 40번까지');
});

it('하루 한도는 Claude로 로그인한 사람에게만 걸린다', async () => {
  const e = claudeEnv({ ACCESS_PASSWORD: PASSWORD, DAILY_PER_PERSON: '2' });
  const { session } = await signIn({ env: e });
  const turn = async (cookie: string) => worker.fetch(post('/api/turn', { messages: [] }, { cookie }), e);
  expect([(await turn(cookieValue(session!))).status, (await turn(cookieValue(session!))).status]).toEqual([400, 400]);
  const refused = await turn(cookieValue(session!));
  expect([refused.status, ((await refused.json()) as { error: { type: string } }).error.type]).toEqual([429, 'daily_limit']);
  const login = await worker.fetch(post('/api/login', { password: PASSWORD }), e);
  for (let i = 0; i < 3; i++) expect((await turn(cookieValue(login.headers.get('set-cookie')!))).status).toBe(400);
});

it('사용 횟수: 사람별·전체 한도, 한국 시각 자정에 새로 시작', async () => {
  const { usage, data, alarms } = usageStore();
  const midnight = Date.UTC(2026, 11, 30, 15); // 한국 시각 12월 31일 0시
  const limits = { person: 2, total: 3 };
  const take = (user: string, now: number) => usage.take(user, limits, now);
  expect([await take('a', midnight - 2), await take('a', midnight - 2), await take('a', midnight - 2)]).toEqual([true, true, false]);
  expect([await take('b', midnight - 1), await take('b', midnight - 1), await take('c', midnight - 1)]).toEqual([true, false, false]);
  expect(alarms).toEqual([midnight]);
  expect(await take('a', midnight)).toBe(true);
  expect(alarms).toEqual([midnight, midnight + 86_400_000]);
  await usage.alarm();
  expect(data.size).toBe(0);
});
