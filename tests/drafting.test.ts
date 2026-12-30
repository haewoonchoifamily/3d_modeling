import { beforeAll, describe, expect, it } from 'vitest';
import { makeSheet, scaleLabel, type Item, type SheetOptions } from '../src/drafting.ts';
import { createKernel, runModel, type Kernel } from '../src/engine/kernel.ts';
import { FRONT, project, RIGHT, TOP, topology } from '../src/projection.ts';
import { toDxf, toPdf, toSvg } from '../src/sheet-files.ts';

let kernel: Kernel;
beforeAll(async () => { kernel = await createKernel(); });
const mesh = (code: string) => runModel(kernel, { title: '', parameters: [], code: `return [part('a', ${code}, '#ffffff')];` }, { merged: true }).merged!;
const options: SheetOptions = { title: '받침대', date: '2026-12-30', paper: 'A4', hidden: true };
// 80×40×60 ㄱ자 받침대: 두께 8, 바닥에 Ø6 구멍 2개, 세운 판에 Ø8 구멍
const BRACKET = `subtract(union(box(80, 40, 8), box(8, 40, 60).translate([-36, 0, 0])),
  cylinder(3, 30).translate([15, 10, -5]), cylinder(3, 30).translate([15, -10, -5]),
  cylinder(4, 30).rotate([0, 90, 0]).translate([-50, 0, 40]))`;
const texts = (items: Item[]) => items.flatMap((i) => (i.type === 'text' ? [i.text] : []));

describe('project', () => {
  it('상자는 네 변만 남기고 겹친 숨은선을 뺀다', () => {
    const shape = topology(mesh('box(80, 40, 20)'));
    for (const direction of [FRONT, TOP, RIGHT]) {
      const { lines } = project(shape, direction);
      expect(lines).toHaveLength(4);
      expect(lines.every((l) => !l.hidden)).toBe(true);
    }
  });
  it('구멍은 위에서 원으로, 앞에서 숨은선 두 줄로 보인다', () => {
    const shape = topology(mesh('subtract(box(80, 40, 20), cylinder(5, 50).translate([10, 5, -10]))'));
    const top = project(shape, TOP);
    expect(top.circles).toHaveLength(1);
    expect(top.circles[0]!.x).toBeCloseTo(10, 2);
    expect(top.circles[0]!.y).toBeCloseTo(5, 2);
    expect(top.circles[0]!.r).toBeCloseTo(5, 2);
    expect(top.lines.some((l) => l.hidden)).toBe(false);
    const hidden = project(shape, FRONT).lines.filter((l) => l.hidden);
    expect(hidden).toHaveLength(2);
    expect(hidden.map((l) => Math.round(l.x1)).sort((a, b) => a - b)).toEqual([5, 15]);
    for (const l of hidden) expect(Math.abs(l.y2 - l.y1)).toBeCloseTo(20, 1);
  });
  it('둥근 면은 윤곽만 그린다', () => {
    const view = project(topology(mesh('cylinder(20, 50)')), FRONT);
    expect(view.lines.filter((l) => !l.hidden)).toHaveLength(4);
    expect(view.lines.filter((l) => l.hidden)).toHaveLength(0);
    expect(project(topology(mesh('sphere(20)')), FRONT).circles).toHaveLength(1);
  });
  it('앞의 물체가 뒤의 물체를 가린다', () => {
    const { lines } = project(topology(mesh('union(box(20, 10, 40).translate([0, -20, 0]), box(60, 10, 20).translate([0, 20, 0]))')), FRONT);
    const behind = lines.filter((l) => Math.abs(l.y1 - 20) < 0.01 && Math.abs(l.y2 - 20) < 0.01);
    expect(behind.filter((l) => l.hidden).map((l) => Math.round(Math.abs(l.x2 - l.x1)))).toEqual([20]);
    expect(behind.filter((l) => !l.hidden).map((l) => Math.round(Math.abs(l.x2 - l.x1)))).toEqual([20, 20]);
  });
});

describe('makeSheet', () => {
  it('전체 치수, 두께, 구멍의 크기와 위치를 적는다', () => {
    const all = texts(makeSheet(mesh(BRACKET), options).items);
    for (const t of ['80', '40', '60', '8', '2-Ø6', 'Ø8', '55', '10', '30', '20', '받침대', 'mm']) expect(all).toContain(t);
  });
  it('모든 그림이 종이 안에 들어가고 크기에 맞는 척도를 고른다', () => {
    for (const [code, paper] of [[BRACKET, 'A4'], ['box(900, 300, 30)', 'A4'], ['box(5, 5, 200)', 'A3'], ['box(3, 2, 1)', 'A4'], ['cylinder(41, 95, { round: 2 })', 'A3'], ['box(10, 700, 10)', 'A4']] as const) {
      const sheet = makeSheet(mesh(code), { ...options, paper });
      for (const i of sheet.items) {
        const points = i.type === 'line' ? [[i.x1, i.y1], [i.x2, i.y2]] : i.type === 'path' ? i.points : [[i.x, i.y]];
        for (const [x, y] of points as [number, number][]) {
          expect(x, code).toBeGreaterThanOrEqual(9.99);
          expect(x, code).toBeLessThanOrEqual(sheet.width - 9.99);
          expect(y, code).toBeGreaterThanOrEqual(9.99);
          expect(y, code).toBeLessThanOrEqual(sheet.height - 9.99);
        }
      }
    }
    expect(scaleLabel(makeSheet(mesh(BRACKET), options).scale)).toBe('1:1');
    expect(scaleLabel(0.5)).toBe('1:2');
  });
  it('둥근 선은 한 줄로 이어 점선이 끊기지 않게 한다', () => {
    const rings = makeSheet(mesh('subtract(cylinder(30, 20), cylinder(10, 10).translate([0, 0, -1]))'), options).items
      .filter((i) => i.type === 'path' && i.stroke === 'hidden' && i.points.length > 20);
    expect(rings).toHaveLength(1);
  });
  it('숨은선을 끌 수 있다', () => {
    const count = (hidden: boolean) => makeSheet(mesh(BRACKET), { ...options, hidden }).items.filter((i) => i.type === 'path' && i.stroke === 'hidden').length;
    expect(count(true)).toBeGreaterThan(0);
    expect(count(false)).toBe(0);
  });
});

describe('파일', () => {
  it('SVG는 이름의 특수문자를 막는다', () => {
    const svg = toSvg(makeSheet(mesh('box(9, 9, 9)'), { ...options, title: '<img src=x>&' }));
    expect(svg).not.toContain('<img');
  });
  it('PDF는 한글을 그림으로 넣고 위치표가 맞는다', () => {
    const drawText = () => ({ width: 1, height: 1, gray: new Uint8Array([0]), mmWidth: 1, mmHeight: 1, mmBase: 0 });
    const pdf = Buffer.from(toPdf(makeSheet(mesh(BRACKET), options), drawText)).toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf).toContain('/Subtype /Image');
    const offsets = [...pdf.matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(pdf.slice(o, o + 9)).toContain(`${i + 1} 0 obj`));
  });
  it('DXF는 척도와 상관없이 실제 길이로 저장한다', () => {
    const sheet = makeSheet(mesh('box(900, 300, 30)'), options);
    expect(sheet.scale).toBeLessThan(1);
    const rows = toDxf(sheet).split('\n');
    const x = rows.flatMap((r, i) => (r === 'OUTLINE' && rows[i - 2] === 'VERTEX' ? [Number(rows[i + 2])] : []));
    // 정면도의 왼쪽 끝에서 900 떨어진 꼭짓점이 있다.
    expect(x.some((v) => Math.abs(v - Math.min(...x) - 900) < 0.05)).toBe(true);
    expect(toDxf(sheet)).toContain('\\U+BC1B');
  });
});
