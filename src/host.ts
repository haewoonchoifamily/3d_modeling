import type { Message } from '../shared/protocol.ts';
import { browserClient, streamTurn } from './claude.ts';

/**
 * 프로그램이 돌아가는 곳에 따라 달라지는 일. 이 파일은 우리 서버(내 컴퓨터, Cloudflare)용이고,
 * claude.ai 페이지로 빌드하면(vite --mode claude) host-claude.ts가 대신 들어간다.
 */
const claude = browserClient();
export const send = (messages: Message[], signal: AbortSignal) => streamTurn(claude, messages, signal);

const hosted = !['localhost', '127.0.0.1'].includes(location.hostname);
export const errors = {
  auth: hosted
    ? 'Claude API 키가 맞지 않습니다. Cloudflare에 등록한 ANTHROPIC_API_KEY를 확인해 주세요.'
    : 'Claude API 키를 확인할 수 없습니다. 프로그램 폴더의 .env 파일에 ANTHROPIC_API_KEY를 넣고 다시 실행해 주세요.',
  network: '연결이 끊어졌습니다. 프로그램이 실행 중인지, 인터넷이 연결되어 있는지 확인해 주세요.',
};

const TYPES = { stl: 'model/stl', glb: 'model/gltf-binary', pdf: 'application/pdf', dxf: 'image/vnd.dxf' };
export type Extension = keyof typeof TYPES;
export async function saveFile(name: string, extension: Extension, data: ArrayBuffer): Promise<void> {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data], { type: TYPES[extension] }));
  link.download = `${name}.${extension}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

export function keepDraft(_input: HTMLTextAreaElement): void {}

/**
 * 인터넷에 배포한 주소에서만 쓰인다. 비밀번호가 맞으면 true.
 * Claude 로그인은 페이지를 떠났다가 돌아오므로 loginResult()가 이어받는다.
 */
export async function askLogin(): Promise<boolean> {
  const methods = (await fetch('/api/login').then((r) => r.json()).catch(() => null)) as { password: boolean; claude: boolean } | null;
  const login = document.querySelector<HTMLDialogElement>('#login')!;
  const password = login.querySelector<HTMLInputElement>('#password')!;
  const problem = login.querySelector('#login-problem')!;
  const submit = login.querySelector<HTMLButtonElement>('button[type=submit]')!;
  login.querySelector<HTMLElement>('#login-claude')!.hidden = !methods?.claude;
  login.querySelector<HTMLElement>('#login-password')!.hidden = submit.hidden = password.disabled = methods?.password === false;
  login.querySelector('form')!.onsubmit = async (e) => {
    e.preventDefault();
    if (password.disabled) return;
    problem.textContent = '';
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: password.value }),
    }).catch(() => null);
    if (response?.ok) {
      password.value = '';
      return login.close('ok');
    }
    problem.textContent = response?.status === 401 ? '비밀번호가 맞지 않습니다.'
      : response?.status === 429 ? '여러 번 틀렸습니다. 1분 뒤에 다시 시도해 주세요.'
      : '로그인하지 못했습니다. 잠시 후 다시 시도해 주세요.';
    password.select();
  };
  login.querySelector<HTMLButtonElement>('button[type=button]')!.onclick = () => login.close();
  login.returnValue = '';
  login.showModal();
  return new Promise((resolve) => {
    login.addEventListener('close', () => resolve(login.returnValue === 'ok'), { once: true });
  });
}

/** Claude 로그인 화면에서 방금 돌아왔으면 그 결과. 주소에 붙은 표시는 지운다. */
export function loginResult(): 'ok' | 'failed' | null {
  const result = new URLSearchParams(location.search).get('login');
  if (result !== 'ok' && result !== 'failed') return null;
  history.replaceState(null, '', location.pathname);
  return result;
}
