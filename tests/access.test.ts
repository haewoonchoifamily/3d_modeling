import { expect, it } from 'vitest';
import worker from '../worker/index.ts';
import { hasSession, passwordMatches, sessionCookie } from '../worker/access.ts';

const PASSWORD = 'correct horse battery';
const env = (over = {}) => ({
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
  const cookie = cookieValue(await sessionCookie('s', 0));
  expect(await hasSession(`a=b; ${cookie}`, 's', 1)).toBe(true);
  expect(await hasSession(cookie, 'changed', 1)).toBe(false);
  expect(await hasSession(cookie, 's', 31 * 86_400_000)).toBe(false);
  expect(await hasSession(cookie.replace(/=\d+/, '=9999999999999'), 's', 1)).toBe(false);
  for (const bad of [null, '', '__Host-session=', '__Host-session=1.zz']) expect(await hasSession(bad, 's', 0)).toBe(false);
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
