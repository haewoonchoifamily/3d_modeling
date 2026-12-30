import wasmUrl from 'manifold-3d/manifold.wasm?url';
import type { ModelSpec } from '../../shared/spec.ts';
import { createKernel, runModel, type BuildResult } from './kernel.ts';

export interface WorkerRequest { id: number; spec: ModelSpec; merged: boolean }
export type WorkerResponse =
  | { type: 'ready' }
  | { type: 'result'; id: number; result: BuildResult }
  | { type: 'error'; id: number; message: string };

const post = self.postMessage.bind(self) as (message: WorkerResponse, transfer?: Transferable[]) => void;
const kernel = await createKernel(wasmUrl);

// 여기서부터 AI가 쓴 코드가 돌아간다. 네트워크·저장소·추가 스크립트에 닿는 길을 막는다.
// (동적 import와 그 밖의 경로는 서버가 이 파일에 붙이는 CSP가 막는다.)
const blocked = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'importScripts',
  'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'navigator', 'postMessage', 'close',
];
for (let target: object | null = self; target; target = Object.getPrototypeOf(target)) {
  for (const name of blocked) {
    if (Object.hasOwn(target, name)) Object.defineProperty(target, name, { value: undefined, configurable: false, writable: false });
  }
}

self.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const { id, spec, merged } = event.data;
  try {
    const result = runModel(kernel, spec, { merged });
    const meshes = result.merged ? [...result.parts, result.merged] : result.parts;
    post({ type: 'result', id, result }, meshes.flatMap((m) => [m.positions.buffer, m.indices.buffer]));
  } catch (error) {
    post({ type: 'error', id, message: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
  }
});
post({ type: 'ready' });
