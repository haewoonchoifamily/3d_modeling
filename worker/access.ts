const COOKIE = '__Host-session';
const DAYS = 30;
export const MIN_PASSWORD = 12;

const encoder = new TextEncoder();
const hmacKey = (secret: string) =>
  crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const toHex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));

/** 걸린 시간으로 비밀번호를 짐작할 수 없게, 서명끼리 비교한다. */
export async function passwordMatches(given: string, expected: string): Promise<boolean> {
  const key = await hmacKey(expected);
  return crypto.subtle.verify('HMAC', key, await crypto.subtle.sign('HMAC', key, encoder.encode(expected)), encoder.encode(given));
}

/** 비밀번호나 API 키를 바꾸면 secret이 달라져 기존 로그인이 모두 풀린다. */
export async function sessionCookie(secret: string, now = Date.now()): Promise<string> {
  const expires = String(now + DAYS * 86_400_000);
  const signature = toHex(await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(expires)));
  return `${COOKIE}=${expires}.${signature}; Path=/; Max-Age=${DAYS * 86_400}; HttpOnly; Secure; SameSite=Strict`;
}

export async function hasSession(cookies: string | null, secret: string, now = Date.now()): Promise<boolean> {
  const value = cookies?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const [, expires, signature] = value?.match(/^(\d{1,16})\.([0-9a-f]{64})$/) ?? [];
  if (!expires || !signature || Number(expires) < now) return false;
  return crypto.subtle.verify('HMAC', await hmacKey(secret), fromHex(signature), encoder.encode(expires));
}
