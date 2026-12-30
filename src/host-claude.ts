import { zipSync } from 'three/addons/libs/fflate.module.js';
import type { Extension } from './host.ts';
import type { Message, TurnEvent } from '../shared/protocol.ts';
import { sampleTurn, type Sample } from './sample.ts';

/** claude.ai 페이지용. 보는 사람의 Claude 계정으로 대화하고, 파일은 claude.ai를 거쳐 저장한다. */
interface Claude {
  use(name: 'sample'): Promise<(Sample & { limits(): Promise<{ images?: { maxCount: number } }> }) | null>;
  use(name: 'downloads'): Promise<{ save(file: { filename: string; data: Blob }): Promise<unknown> } | null>;
  hot?: { snapshot(state: () => unknown): void; ready?(start: (state: { draft?: unknown }) => void): void };
}
const claude = (window as { claude?: Claude }).claude;

export async function* send(messages: Message[], signal: AbortSignal): AsyncGenerator<TurnEvent> {
  const sample = await claude?.use('sample');
  if (!sample) return yield { type: 'error', code: 'unavailable', message: 'sample is not available' };
  const limits = await sample.limits().catch(() => null);
  yield* sampleTurn(sample, limits?.images?.maxCount ?? 0, messages, signal);
}

export const errors = {
  auth: 'Claude에 연결하지 못했습니다. claude.ai에 다시 로그인해 주세요.',
  network: 'Claude와의 연결이 끊어졌습니다. 잠시 후 다시 시도해 주세요.',
};

export async function saveFile(name: string, extension: Extension, data: ArrayBuffer): Promise<void> {
  const downloads = await claude?.use('downloads');
  if (!downloads) throw new Error('downloads is not available');
  // claude.ai는 .glb와 .dxf를 바로 저장하지 못하므로 zip에 담는다.
  const file = extension === 'stl' || extension === 'pdf'
    ? { filename: `${name}.${extension}`, data: new Blob([data]) }
    : { filename: `${name}.zip`, data: new Blob([zipSync({ [`${name}.${extension}`]: new Uint8Array(data) }) as Uint8Array<ArrayBuffer>]) };
  try {
    await downloads.save(file);
  } catch (error) {
    if ((error as { code?: string }).code !== 'declined') throw error;
  }
}

/** 페이지가 새 버전으로 바뀌어도 쓰던 글이 남게 한다. */
export function keepDraft(input: HTMLTextAreaElement): void {
  claude?.hot?.snapshot(() => ({ draft: input.value }));
  claude?.hot?.ready?.((state) => {
    if (typeof state?.draft === 'string' && !input.value) input.value = state.draft;
  });
}

export const askLogin = async () => false;
export const loginResult = (): 'ok' | 'failed' | null => null;
