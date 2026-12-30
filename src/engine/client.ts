import type { ModelSpec } from '../../shared/spec.ts';
import type { BuildResult } from './kernel.ts';
import type { WorkerRequest, WorkerResponse } from './worker.ts';

const TIMEOUT_MS = 20_000;
const LOAD_TIMEOUT_MS = 30_000;
/** 형상 엔진의 WASM 메모리는 자동으로 비워지지 않으므로 가끔 새 Worker로 바꾼다. */
const BUILDS_PER_WORKER = 30;

export class BuildError extends Error {}

/** 모델 코드를 격리된 Worker에서 한 번에 하나씩 실행한다. */
export class Engine {
  #worker: Worker | null = null;
  #ready: Promise<void> | null = null;
  #builds = 0;
  #nextId = 1;
  #queue: Promise<unknown> = Promise.resolve();

  build(spec: ModelSpec, opts: { merged?: boolean } = {}): Promise<BuildResult> {
    const run = this.#queue.then(() => this.#run(spec, opts.merged ?? false));
    this.#queue = run.catch(() => {});
    return run;
  }

  async #run(spec: ModelSpec, merged: boolean): Promise<BuildResult> {
    if (this.#builds >= BUILDS_PER_WORKER) this.#stop();
    if (!this.#worker) this.#start();
    await this.#ready;
    const worker = this.#worker!;
    this.#builds++;
    const id = this.#nextId++;
    try {
      return await new Promise<BuildResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.#stop();
          reject(new BuildError(`Timed out after ${TIMEOUT_MS / 1000}s. The code has an endless loop or is far too detailed.`));
        }, TIMEOUT_MS);
        worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
          if (data.type === 'ready' || data.id !== id) return;
          clearTimeout(timer);
          if (data.type === 'result') resolve(data.result);
          else reject(new BuildError(data.message));
        };
        worker.onerror = (event) => {
          clearTimeout(timer);
          this.#stop();
          reject(new BuildError(event.message || 'The geometry engine crashed.'));
        };
        worker.postMessage({ id, spec, merged } satisfies WorkerRequest);
      });
    } finally {
      worker.onmessage = null;
    }
  }

  #start() {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'modeler' });
    this.#worker = worker;
    this.#builds = 0;
    this.#ready = new Promise((resolve, reject) => {
      const fail = () => { this.#stop(); reject(new BuildError('The geometry engine failed to load.')); };
      const timer = setTimeout(fail, LOAD_TIMEOUT_MS);
      worker.onmessage = () => { clearTimeout(timer); resolve(); };
      worker.onerror = () => { clearTimeout(timer); fail(); };
    });
  }

  #stop() {
    this.#worker?.terminate();
    this.#worker = null;
    this.#ready = null;
  }
}
