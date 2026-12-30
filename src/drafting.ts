import type { MeshData } from './engine/kernel.ts';
import { FRONT, ISOMETRIC, project, RIGHT, TOP, topology, type Circle, type View } from './projection.ts';

/** 종이 위의 도면. 좌표는 종이의 mm이고, 왼쪽 아래가 원점, y는 위쪽이다. */
export type Stroke = 'outline' | 'hidden' | 'center' | 'thin' | 'frame';
export type Item =
  | { type: 'line'; stroke: Stroke; x1: number; y1: number; x2: number; y2: number }
  | { type: 'path'; stroke: Stroke; points: [number, number][] }
  | { type: 'circle'; stroke: Stroke; x: number; y: number; r: number }
  | { type: 'arrow'; x: number; y: number; /** 화살촉이 가리키는 방향(라디안) */ angle: number }
  | { type: 'text'; x: number; y: number; size: number; text: string; middle?: boolean; vertical?: boolean };
export interface Sheet { width: number; height: number; /** 종이 위 길이 ÷ 실제 길이 */ scale: number; items: Item[] }

export const PAPERS = { A4: [297, 210], A3: [420, 297] } as const;
export type Paper = keyof typeof PAPERS;
export interface SheetOptions { title: string; date: string; paper: Paper; hidden: boolean }

const SCALES = [50, 20, 10, 5, 2, 1, 1 / 2, 1 / 5, 1 / 10, 1 / 20, 1 / 50, 1 / 100, 1 / 200, 1 / 500];
const FRAME = 10;
const TITLE_HEIGHT = 24;
const TITLE_WIDTH = 130;
const ROW = 7; // 치수선 사이의 간격
const FIRST_ROW = 9;
const TEXT = 3;
const ARROW = 2.5;
/** 한쪽에 전체 치수 말고 더 넣을 수 있는 치수의 수. 더 많으면 알아보기 어렵다. */
const MAX_STEPS = 5;

export const number = (v: number) => String(+v.toFixed(2));
export const scaleLabel = (s: number) => (s >= 1 ? `${s}:1` : `1:${Math.round(1 / s)}`);
const textWidth = (text: string, size: number) => text.length * size * 0.56;

/** 왼쪽(또는 아래) 끝에서 잰 위치 가운데 치수를 적을 만한 것을 고른다. */
function steps(view: View, axis: 0 | 1, known: number[]): number[] {
  const [low, high] = [view.min[axis], view.max[axis]];
  const span = high - low;
  const found: { at: number; weight: number }[] = [];
  const put = (at: number, weight: number) => {
    const same = found.find((f) => Math.abs(f.at - at) < Math.max(0.02, span * 1e-4));
    if (same) same.weight += weight; else found.push({ at, weight });
  };
  const cross = view.max[1 - axis]! - view.min[1 - axis]!;
  for (const c of view.circles) put(axis ? c.y : c.x, cross * 10);
  for (const l of view.lines) {
    if (!l.sharp) continue;
    const [along, across] = axis ? [Math.abs(l.y2 - l.y1), Math.abs(l.x2 - l.x1)] : [Math.abs(l.x2 - l.x1), Math.abs(l.y2 - l.y1)];
    if (along < 1e-3 && across > cross * 0.08) put(axis ? l.y1 : l.x1, across * (l.hidden ? 0.5 : 1));
  }
  return found
    .filter(({ at }) => at - low > span * 1e-3 && high - at > span * 1e-3)
    .filter(({ at }) => !known.some((k) => Math.abs(k - at) < Math.max(0.02, span * 1e-4)))
    .sort((p, q) => q.weight - p.weight).slice(0, MAX_STEPS).map((f) => f.at).sort((p, q) => p - q);
}

/** 삼각법으로 정면도, 평면도(위), 우측면도(오른쪽), 입체도를 놓고 치수를 적는다. */
export function makeSheet(mesh: MeshData, options: SheetOptions): Sheet {
  const shape = topology(mesh);
  const [front, top, right, iso] = [FRONT, TOP, RIGHT, ISOMETRIC].map((d) => project(shape, d)) as [View, View, View, View];
  const [paperWidth, paperHeight] = PAPERS[options.paper];
  const [w, h] = [front.max[0] - front.min[0], front.max[1] - front.min[1]];
  const d = top.max[1] - top.min[1];

  // 같은 치수는 한 번만: 정면도, 평면도, 우측면도 차례로 새로 보이는 것만 적는다.
  const x1 = steps(front, 0, []);
  const z1 = steps(front, 1, []);
  const x2 = steps(top, 0, x1);
  const y2 = steps(top, 1, []);
  const y3 = steps(right, 0, y2);
  const z3 = steps(right, 1, z1);

  const rows = (n: number) => (n ? FIRST_ROW + (n - 1) * ROW + 5 : 4);
  const left = rows(Math.max(z1.length, y2.length) + 1);
  const below = rows(Math.max(x1.length + 1, y3.length));
  const above = rows(x2.length);
  const beside = Math.max(rows(z3.length), 14);
  const gap = 16;
  const isoWidth = 48;
  const roomX = paperWidth - 2 * FRAME - left - gap;
  const roomY = paperHeight - 2 * FRAME - TITLE_HEIGHT - below - above - gap;
  const fits = (s: number) => w * s + Math.max(d * s + beside, isoWidth) <= roomX && (h + d) * s <= roomY;
  const scale = SCALES.find(fits) ?? SCALES.at(-1)!;

  const items: Item[] = [];
  const rightColumn = Math.max(d * scale + beside, isoWidth);
  const spareX = Math.max(0, roomX - w * scale - rightColumn);
  const spareY = Math.max(0, roomY - (h + d) * scale);
  const originX = FRAME + left + spareX * 0.35;
  const originY = FRAME + TITLE_HEIGHT + below + spareY * 0.4;
  const topY = originY + h * scale + gap + spareY * 0.2;
  const rightX = originX + w * scale + gap + spareX * 0.25;

  const place = (view: View, x: number, y: number, s: number) => ({
    x: (v: number) => x + (v - view.min[0]) * s, y: (v: number) => y + (v - view.min[1]) * s, s, view,
  });
  type Placed = ReturnType<typeof place>;
  const line = (stroke: Stroke, x1: number, y1: number, x2: number, y2: number) => items.push({ type: 'line', stroke, x1, y1, x2, y2 });
  const draw = (p: Placed, hidden: boolean) => {
    const placed = p.view.lines.map((l) => ({ hidden: l.hidden, x1: p.x(l.x1), y1: p.y(l.y1), x2: p.x(l.x2), y2: p.y(l.y2) }));
    for (const isHidden of hidden ? [false, true] : [false]) {
      const own = placed.filter((l) => l.hidden === isHidden);
      items.push(...chain(own).map((points): Item => ({ type: 'path', stroke: isHidden ? 'hidden' : 'outline', points })));
    }
  };

  /** 치수선 하나. across면 가로 치수, 아니면 세로 치수. at은 치수선의 위치, from은 도형 쪽 끝이다. */
  const dimension = (across: boolean, a: number, b: number, from: number, at: number, value: number, base: boolean) => {
    const put = (u1: number, v1: number, u2: number, v2: number) => (across ? line('thin', u1, v1, u2, v2) : line('thin', v1, u1, v2, u2));
    const arrow = (u: number, positive: boolean) => items.push(across
      ? { type: 'arrow', x: u, y: at, angle: positive ? 0 : Math.PI }
      : { type: 'arrow', x: at, y: u, angle: positive ? Math.PI / 2 : -Math.PI / 2 });
    const side = Math.sign(at - from);
    // 기준 쪽 보조선은 여러 치수가 함께 쓰므로 맨 바깥 치수에서만 긋는다.
    for (const u of base ? [a, b] : [b]) put(u, from + side * 1, u, at + side * 1.5);
    const text = number(value);
    const width = textWidth(text, TEXT);
    const wide = b - a > width + 2 * ARROW + 1;
    let center = (a + b) / 2;
    if (wide) {
      put(a, at, b, at);
      arrow(a, false);
      arrow(b, true);
    } else {
      // 좁으면 화살표를 밖에서 안으로 넣고 숫자를 옆에 적는다.
      center = b + ARROW + 1.5 + width / 2;
      put(a - ARROW - 1.5, at, center + width / 2, at);
      arrow(a, true);
      arrow(b, false);
    }
    items.push(across
      ? { type: 'text', x: center, y: at + 0.8, size: TEXT, text, middle: true }
      : { type: 'text', x: at - 0.8, y: center, size: TEXT, text, middle: true, vertical: true });
  };
  /** 기준 끝에서 잰 치수를 짧은 것부터 바깥으로 쌓고, 맨 바깥에 전체 치수를 놓는다. */
  const dimensions = (p: Placed, across: boolean, list: number[], side: 1 | -1, overall: boolean) => {
    const axis = across ? 0 : 1;
    const [to, edge] = across ? [p.x, side < 0 ? p.y(p.view.min[1]) : p.y(p.view.max[1])] : [p.y, side < 0 ? p.x(p.view.min[0]) : p.x(p.view.max[0])];
    const [low, high] = [p.view.min[axis], p.view.max[axis]];
    [...list, ...(overall ? [high] : [])].forEach((v, i, all) => {
      dimension(across, to(low), to(v), edge, edge + side * (FIRST_ROW + i * ROW), v - low, i === all.length - 1);
    });
  };

  const placedFront = place(front, originX, originY, scale);
  const placedTop = place(top, originX, topY, scale);
  const placedRight = place(right, rightX, originY, scale);
  const main = [placedFront, placedTop, placedRight];
  for (const p of main) draw(p, options.hidden);
  dimensions(placedFront, true, x1, -1, true);
  dimensions(placedFront, false, z1, -1, true);
  dimensions(placedTop, true, x2, 1, false);
  dimensions(placedTop, false, y2, -1, true);
  dimensions(placedRight, true, y3, -1, false);
  dimensions(placedRight, false, z3, 1, false);

  // 원: 중심선과 지름. 크기가 같은 원은 묶어서 "4-Ø6"처럼 한 번 적는다.
  const labelled: number[] = [];
  for (const p of main) {
    const groups: View['circles'][] = [];
    for (const c of p.view.circles) {
      const reach = c.r * p.s + 2;
      line('center', p.x(c.x) - reach, p.y(c.y), p.x(c.x) + reach, p.y(c.y));
      line('center', p.x(c.x), p.y(c.y) - reach, p.x(c.x), p.y(c.y) + reach);
      const group = groups.find((g) => Math.abs(g[0]!.r - c.r) < 0.01);
      if (group) group.push(c); else groups.push([c]);
    }
    for (const group of groups) {
      const r = group[0]!.r;
      // 공처럼 어느 쪽에서 보아도 원이면 한 번만 적는다.
      if (labelled.some((l) => Math.abs(l - r) < 0.01)) continue;
      const text = `${group.length > 1 ? `${group.length}-` : ''}Ø${number(r * 2)}`;
      const width = textWidth(text, TEXT) + 1;
      const { sx, sy, ex, ey, angle, way } = freeSpot(items, group.map((c) => ({ x: p.x(c.x), y: p.y(c.y), r: r * p.s })), width, paperWidth, paperHeight);
      line('thin', sx, sy, ex, ey);
      line('thin', ex, ey, ex + way * width, ey);
      items.push({ type: 'arrow', x: sx, y: sy, angle: angle + Math.PI });
      items.push({ type: 'text', x: ex + (way * width) / 2, y: ey + 0.8, size: TEXT, text, middle: true });
    }
    labelled.push(...groups.map((g) => g[0]!.r));
  }

  // 입체도는 남는 자리에 맞춘다. 치수를 재는 그림이 아니므로 숨은선을 넣지 않는다.
  const [isoW, isoH] = [iso.max[0] - iso.min[0], iso.max[1] - iso.min[1]];
  const boxW = paperWidth - FRAME - 4 - rightX;
  const boxY = Math.max(topY, originY + h * scale + rows(0) + 6);
  const boxH = paperHeight - FRAME - 4 - boxY;
  const isoScale = Math.min(boxW / isoW, boxH / isoH, scale);
  draw(place(iso, rightX + (boxW - isoW * isoScale) / 2, boxY + (boxH - isoH * isoScale) / 2, isoScale), false);

  frame(items, paperWidth, paperHeight, scale, options);
  return { width: paperWidth, height: paperHeight, scale, items };
}

/** 지름 글자를 놓을 자리: 다른 선이나 글자와 덜 겹치고 원에서 가까운 곳을 고른다. */
function freeSpot(items: Item[], circles: Circle[], width: number, paperWidth: number, paperHeight: number) {
  const lines = items.flatMap((i) => (i.type === 'line' ? [i] : i.type === 'path'
    ? i.points.slice(1).map(([x2, y2], n) => ({ x1: i.points[n]![0], y1: i.points[n]![1], x2, y2 })) : []));
  const texts = items.filter((i) => i.type === 'text');
  const candidates = circles.flatMap(({ x, y, r }) => [45, 30, 60, 135, 150, 120, -45, -30, -60, -135, -150, -120].flatMap((degrees, turn) => [7, 12, 18, 25, 33].map((reach) => {
    const angle = (degrees * Math.PI) / 180;
    const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
    const [sx, sy] = [x + ux * r, y + uy * r];
    const [ex, ey] = [sx + ux * reach, sy + uy * reach];
    const way = ux < 0 ? -1 : 1;
    const box = { x1: Math.min(ex, ex + way * width) - 0.8, x2: Math.max(ex, ex + way * width) + 0.8, y1: ey - 0.8, y2: ey + TEXT + 0.8 };
    let cost = reach + turn * 0.2;
    if (box.x1 < FRAME || box.x2 > paperWidth - FRAME || box.y1 < FRAME + TITLE_HEIGHT || box.y2 > paperHeight - FRAME) cost += 1e4;
    for (const t of texts) {
      const [w, h] = [textWidth(t.text, t.size), t.size];
      const [tx1, tx2, ty1, ty2] = t.vertical ? [t.x - h, t.x, t.y - w / 2, t.y + w / 2] : [t.x - (t.middle ? w / 2 : 0), t.x + (t.middle ? w / 2 : w), t.y, t.y + h];
      if (box.x1 < tx2 && box.x2 > tx1 && box.y1 < ty2 && box.y2 > ty1) cost += 500;
    }
    for (const l of lines) if (touches(l, box)) cost += 40;
    return { sx, sy, ex, ey, angle, way, cost };
  })));
  return candidates.reduce((best, c) => (c.cost < best.cost ? c : best));
}

type Segment = { x1: number; y1: number; x2: number; y2: number };

/** 끝이 맞닿은 선분을 한 줄로 잇는다. 토막마다 따로 그으면 곡선의 점선이 실선처럼 보인다. */
function chain(segments: Segment[]): [number, number][][] {
  const key = (x: number, y: number) => `${Math.round(x * 50)},${Math.round(y * 50)}`;
  const at = new Map<string, number[]>();
  segments.forEach((s, i) => {
    for (const k of [key(s.x1, s.y1), key(s.x2, s.y2)]) at.set(k, [...(at.get(k) ?? []), i]);
  });
  const used = new Set<number>();
  const grow = (points: [number, number][]) => {
    for (;;) {
      const here = key(...points.at(-1)!);
      const ends = at.get(here)!;
      // 셋 이상이 만나는 곳에서는 어느 쪽으로 이을지 정할 수 없으므로 끊는다.
      const next = ends.length === 2 ? ends.find((i) => !used.has(i)) : undefined;
      if (next === undefined) return;
      used.add(next);
      const s = segments[next]!;
      points.push(key(s.x1, s.y1) === here ? [s.x2, s.y2] : [s.x1, s.y1]);
    }
  };
  return segments.flatMap((s, i) => {
    if (used.has(i)) return [];
    used.add(i);
    const points: [number, number][] = [[s.x1, s.y1], [s.x2, s.y2]];
    grow(points);
    points.reverse();
    grow(points);
    return [points];
  });
}

/** 선분이 상자를 지나는가 */
function touches(l: Segment, box: Segment): boolean {
  let [from, to] = [0, 1];
  for (const [start, delta, low, high] of [[l.x1, l.x2 - l.x1, box.x1, box.x2], [l.y1, l.y2 - l.y1, box.y1, box.y2]] as const) {
    if (Math.abs(delta) < 1e-9) {
      if (start < low || start > high) return false;
      continue;
    }
    const [m, n] = [(low - start) / delta, (high - start) / delta];
    from = Math.max(from, Math.min(m, n));
    to = Math.min(to, Math.max(m, n));
  }
  return from <= to;
}

function frame(items: Item[], width: number, height: number, scale: number, { title, date, paper }: SheetOptions) {
  const line = (stroke: Stroke, x1: number, y1: number, x2: number, y2: number) => items.push({ type: 'line', stroke, x1, y1, x2, y2 });
  const box = (x1: number, y1: number, x2: number, y2: number) => {
    line('frame', x1, y1, x2, y1); line('frame', x2, y1, x2, y2); line('frame', x2, y2, x1, y2); line('frame', x1, y2, x1, y1);
  };
  const [right, bottom] = [width - FRAME, FRAME];
  box(FRAME, FRAME, right, height - FRAME);
  const left = right - TITLE_WIDTH;
  box(left, bottom, right, bottom + 20);
  line('thin', left, bottom + 10, right - 28, bottom + 10);
  line('thin', right - 28, bottom, right - 28, bottom + 20);
  const cell = (x: number, y: number, label: string, value: string, size = 3.5) => {
    items.push({ type: 'text', x: x + 1.5, y: y + 6.6, size: 2.2, text: label });
    items.push({ type: 'text', x: x + 1.5, y: y + 1.8, size, text: value });
  };
  cell(left, bottom + 10, '품명', title.length > 24 ? `${title.slice(0, 23)}…` : title);
  const columns: [string, string][] = [['척도', scaleLabel(scale)], ['단위', 'mm'], ['용지', paper], ['날짜', date]];
  let x = left;
  columns.forEach(([label, value], i) => {
    cell(x, bottom, label, value);
    x += [24, 20, 20, 38][i]!;
    if (i < 3) line('thin', x, bottom, x, bottom + 10);
  });
  // 삼각법 기호: 원뿔대를 오른쪽에서 본 모양(두 원)이 왼쪽, 옆모습이 오른쪽
  items.push({ type: 'text', x: right - 26.5, y: bottom + 16.6, size: 2.2, text: '삼각법' });
  const [cx, cy] = [right - 20, bottom + 8.5];
  items.push({ type: 'circle', stroke: 'thin', x: cx, y: cy, r: 4 }, { type: 'circle', stroke: 'thin', x: cx, y: cy, r: 2 });
  const [nx, fx] = [right - 12.5, right - 4.5];
  line('thin', nx, cy - 2, nx, cy + 2); line('thin', fx, cy - 4, fx, cy + 4);
  line('thin', nx, cy + 2, fx, cy + 4); line('thin', nx, cy - 2, fx, cy - 4);
  line('center', cx - 5.5, cy, right - 3, cy); line('center', cx, cy - 5.5, cx, cy + 5.5);
}
