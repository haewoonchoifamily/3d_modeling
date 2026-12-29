import { beforeAll, describe, expect, it } from 'vitest';
import { validateSpec, type ModelSpec } from '../shared/spec.ts';
import { createKernel, runModel, type Kernel } from '../src/engine/kernel.ts';

let kernel: Kernel;
beforeAll(async () => { kernel = await createKernel(); });
const spec = (code: string, parameters: ModelSpec['parameters'] = []): ModelSpec => ({ title: 't', parameters, code });
const run = (code: string) => runModel(kernel, spec(code));
const size = (code: string) => run(code).parts[0]!.size.map((v) => +v.toFixed(2));

describe('도형', () => {
  it.each([
    ['box(10, 20, 30)', [10, 20, 30]],
    ['box(10, 20, 30, { round: 2 })', [10, 20, 30]],
    ['cylinder(5, 12)', [10, 10, 12]],
    ['cylinder(5, 12, { top: 2 })', [10, 10, 12]],
    ['cylinder(5, 12, { round: 1 })', [10, 10, 12]],
    ['sphere(5)', [10, 10, 10]],
    ['torus(10, 2)', [24, 24, 4]],
    ['extrude(rect(10, 20, 3), 5)', [10, 20, 5]],
    ['extrude(polygon([[0,0],[0,10],[10,0]]), 5)', [10, 10, 5]],
    ['extrude(ngon(6, 5), 3, { twist: 60 })', null],
    ['revolve(polygon([[2,0],[5,0],[5,8],[2,8]]))', [10, 10, 8]],
    ['tube([[0,0,0],[0,0,20]], 2)', [4, 4, 24]],
    ['tube([[0,0,0],[20,0,10],[0,0,20]], 2)', null],
    ['tube([[10,0,0],[0,10,0],[-10,0,0],[0,-10,0]], 1, { closed: true })', null],
    ['hull(sphere(2), sphere(2).translate([10,0,0]))', [14, 4, 4]],
  ])('%s', (expr, expected) => {
    const result = run(`return [part('a', ${expr})]`);
    expect(result.bodies).toBe(1);
    expect(result.parts[0]!.volume).toBeGreaterThan(0);
    if (expected) expect(size(`return [part('a', ${expr})]`)).toEqual(expected);
  });

  it('원점 규칙: 상자와 원기둥은 XY 가운데, 바닥은 z=0', () => {
    for (const e of ['box(10,10,10)', 'box(10,10,10,{round:1})', 'cylinder(5,10)', 'cylinder(5,10,{round:1})']) {
      const { min, max } = run(`return [part('a', ${e})]`).bounds;
      expect(min[2]).toBeCloseTo(0, 2);
      expect(min[0]).toBeCloseTo(-max[0], 2);
    }
  });

  it('구멍을 빼면 부피가 줄고, 치수 변수를 쓸 수 있다', () => {
    const r = runModel(kernel, spec(
      `const plate = box(p.w, 40, 5);
       const holes = [-1, 1].map(s => cylinder(2, 7).translate([s * 10, 0, -1]));
       return [part('판', subtract(plate, holes), '#ff0000')]`,
      [{ name: 'w', label: '폭', value: 60, min: 40, max: 100, step: 1, unit: 'mm' }],
    ));
    expect(r.parts[0]!.size[0]).toBeCloseTo(60);
    expect(r.parts[0]!.volume).toBeCloseTo(60 * 40 * 5 - 2 * Math.PI * 4 * 5, -1);
  });

  it('떨어진 덩어리를 세고, 겹친 부품을 하나로 합친다', () => {
    expect(run(`return [part('a', box(5,5,5)), part('b', box(5,5,5).translate([20,0,0]))]`).bodies).toBe(2);
    const r = runModel(kernel, spec(`return [part('a', box(10,10,10)), part('b', box(10,10,10).translate([5,0,0]))]`), { merged: true });
    expect(r.bodies).toBe(1);
    expect(r.merged!.indices.length).toBeGreaterThan(0);
  });
});

describe('잘못된 코드', () => {
  it.each([
    ['return []', /no parts/],
    ['box(1,1,1)', /must `return`/],
    [`return [part('a', box(-1,1,1))]`, /positive/],
    [`return [part('a', box(NaN,1,1))]`, /positive/],
    [`return [part('a', subtract(box(1,1,1), box(9,9,9)))]`, /empty/],
    [`return [part('a', box(1,1,1)), part('a', box(1,1,1))]`, /unique/],
    [`return [part('a', box(1,1,1), 'red')]`, /hex/],
    [`return [part('a', union(box(1,1,1), circle(1)))]`, /mix/],
    [`return [part('a', union(undefined))]`, /not a shape/],
    ['return [', /./],
  ])('%s', (code, message) => expect(() => run(code)).toThrow(message));
});

describe('validateSpec', () => {
  const p = { name: 'h', label: '높이', value: 5, min: 1, max: 10, step: 1, unit: 'mm' };
  const base = { title: '컵', parameters: [p], code: 'return []' };
  it('올바른 입력', () => expect(validateSpec(base)).toEqual({ spec: base }));
  it.each([
    [null], [{ ...base, code: undefined }], [{ ...base, parameters: undefined }],
    [{ ...base, parameters: [{ ...p, name: 'a b' }] }], [{ ...base, parameters: [p, p] }],
    [{ ...base, parameters: [{ ...p, value: 50 }] }], [{ ...base, parameters: [{ ...p, step: 0 }] }],
    [{ ...base, parameters: [{ ...p, max: '10' }] }],
  ])('거부 %#', (bad) => expect(validateSpec(bad)).toHaveProperty('error'));
});
