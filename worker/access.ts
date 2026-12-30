const COOKIE = '__Host-session';
const DAYS = 30;
export const MIN_PASSWORD = 12;
/** 비밀번호로 들어온 사람. Claude로 로그인한 사람은 personId()가 준 값으로 구별한다. */
export const PASSWORD_USER = 'password';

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

/** Claude가 준 식별자를 되돌릴 수 없는 값으로 바꾼다. 원래 값은 어디에도 남기지 않는다. */
export async function personId(sub: string, secret: string): Promise<string> {
  return toHex(await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(`person\n${sub}`))).slice(0, 32);
}

/** 비밀번호나 키를 바꾸면 secret이 달라져 기존 로그인이 모두 풀린다. */
export async function sessionCookie(user: string, secret: string, now = Date.now()): Promise<string> {
  const session = `${now + DAYS * 86_400_000}.${user}`;
  const signature = toHex(await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(session)));
  return `${COOKIE}=${session}.${signature}; Path=/; Max-Age=${DAYS * 86_400}; HttpOnly; Secure; SameSite=Strict`;
}

/** 로그인한 사람. 로그인하지 않았으면 null */
export async function sessionUser(cookies: string | null, secret: string, now = Date.now()): Promise<string | null> {
  const [, session, expires, user, signature] = readCookie(cookies, COOKIE)?.match(/^((\d{1,16})\.(password|[0-9a-f]{32}))\.([0-9a-f]{64})$/) ?? [];
  if (!session || !user || !signature || Number(expires) < now) return null;
  return (await crypto.subtle.verify('HMAC', await hmacKey(secret), fromHex(signature), encoder.encode(session))) ? user : null;
}

export const readCookie = (cookies: string | null, name: string) =>
  cookies?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
