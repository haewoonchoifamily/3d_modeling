import { expect, it } from 'vitest';
import { canRedo, canUndo, current, emptyHistory, goTo, push } from '../src/history.ts';
import { toStl } from '../src/export.ts';
import { createKernel, runModel } from '../src/engine/kernel.ts';

const v = (title: string, tweaked?: string) => ({ spec: { title, parameters: [], code: '' }, label: title, toolUseId: title, tweaked });

it('되돌린 뒤 새로 만들면 다시하기 기록이 사라진다', () => {
  let h = push(push(push(emptyHistory(), v('1')), v('2')), v('3'));
  h = goTo(h, 0);
  expect([canUndo(h), canRedo(h)]).toEqual([false, true]);
  h = push(h, v('4'));
  expect(h.versions.map((x) => x.label)).toEqual(['1', '4']);
  expect(canRedo(h)).toBe(false);
});

it('같은 슬라이더를 이어서 움직이면 기록 하나로 합친다', () => {
  let h = push(emptyHistory(), v('1'));
  for (const t of ['a', 'b']) h = push(h, v(t, 'height'));
  h = push(h, v('c', 'width'));
  expect(h.versions.map((x) => x.label)).toEqual(['1', 'b', 'c']);
  expect(current(h)!.label).toBe('c');
});

it('STL은 닫힌 입체이고 부피가 맞다', async () => {
  const r = runModel(await createKernel(), { title: '', parameters: [], code: `return [part('a', box(10,20,30)), part('b', box(5,5,40))]` }, { merged: true });
  const view = new DataView(toStl(r.merged!));
  const n = view.getUint32(80, true);
  expect(view.byteLength).toBe(84 + 50 * n);
  let volume = 0;
  const edges = new Map<string, number>();
  for (let t = 0; t < n; t++) {
    const p = [0, 1, 2].map((i) => [0, 1, 2].map((k) => view.getFloat32(84 + t * 50 + 12 + i * 12 + k * 4, true)));
    const [a, b, c] = p as [number[], number[], number[]];
    volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    for (let i = 0; i < 3; i++) {
      const [s, e] = [p[i]!.join(), p[(i + 1) % 3]!.join()];
      edges.set(`${s}>${e}`, (edges.get(`${s}>${e}`) ?? 0) + 1);
    }
  }
  expect(volume).toBeCloseTo(6000 + 250, 1);
  for (const [k, count] of edges) expect(edges.get(k.split('>').reverse().join('>'))).toBe(count);
});
