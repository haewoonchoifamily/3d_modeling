import type { ModelSpec } from '../shared/spec.ts';

export interface Version {
  spec: ModelSpec;
  label: string;
  /** 이 모델의 코드를 만든 도구 호출. AI가 아는 모델과 지금 모델이 같은지 견주는 데 쓴다. */
  toolUseId: string;
  /** 슬라이더로 바꾼 치수 이름. 같은 슬라이더를 이어서 움직이면 기록 하나로 합친다. */
  tweaked?: string;
}
export interface History { versions: Version[]; index: number }

const MAX_VERSIONS = 200;

export const emptyHistory = (): History => ({ versions: [], index: -1 });
export const current = (h: History): Version | undefined => h.versions[h.index];
export const canUndo = (h: History) => h.index > 0;
export const canRedo = (h: History) => h.index < h.versions.length - 1;

export function push(h: History, version: Version): History {
  const last = current(h);
  const replace = version.tweaked !== undefined && last?.tweaked === version.tweaked;
  const kept = h.versions.slice(0, replace ? h.index : h.index + 1);
  const versions = [...kept, version].slice(-MAX_VERSIONS);
  return { versions, index: versions.length - 1 };
}

export function goTo(h: History, index: number): History {
  return { ...h, index: Math.max(0, Math.min(h.versions.length - 1, index)) };
}
