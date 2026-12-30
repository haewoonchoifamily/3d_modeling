import type { MeshData } from './engine/kernel.ts';

/** 3D 모델을 한 방향에서 본 선 그림으로 바꾼다. 좌표는 mm, y는 위쪽이다. */
export type Vec = [number, number, number];
export interface Direction { right: Vec; up: Vec; toViewer: Vec }
export interface Line { x1: number; y1: number; x2: number; y2: number; hidden: boolean; /** 둥근 면의 윤곽이 아니라 실제 모서리 */ sharp: boolean }
export interface Circle { x: number; y: number; r: number }
export interface View { lines: Line[]; circles: Circle[]; min: [number, number]; max: [number, number] }

export const FRONT: Direction = { right: [1, 0, 0], up: [0, 0, 1], toViewer: [0, -1, 0] };
export const TOP: Direction = { right: [1, 0, 0], up: [0, 1, 0], toViewer: [0, 0, 1] };
export const RIGHT: Direction = { right: [0, 1, 0], up: [0, 0, 1], toViewer: [1, 0, 0] };
const [a, b, c] = [Math.SQRT1_2, 1 / Math.sqrt(6), 1 / Math.sqrt(3)];
export const ISOMETRIC: Direction = { right: [a, a, 0], up: [-b, b, 2 * b], toViewer: [c, -c, c] };

/** 이보다 크게 꺾이면 모서리로, 작으면 곡면을 나눈 자국으로 본다. */
const SHARP_COS = Math.cos((30 * Math.PI) / 180);
/** 가려짐을 판단하는 깊이 그림의 긴 변 */
const PIXELS = 1600;

interface Topology { vertices: Float64Array; triangles: Uint32Array; normals: Float64Array; edges: { a: number; b: number; t1: number; t2: number }[] }

/** 여러 방향에서 함께 쓰는 정보: 이웃한 삼각형과 법선 */
export function topology({ positions, indices }: MeshData): Topology {
  // 같은 자리의 점을 하나로 합쳐야 이웃한 면을 찾을 수 있다.
  const ids = new Map<string, number>();
  const points: number[] = [];
  const weld = Array.from({ length: positions.length / 3 }, (_, i) => {
    const p = [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
    const key = p.map((v) => Math.round(v * 1e4)).join();
    let id = ids.get(key);
    if (id === undefined) {
      ids.set(key, (id = points.length / 3));
      points.push(...p);
    }
    return id;
  });
  const vertices = new Float64Array(points);
  const kept: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const [p, q, r] = [weld[indices[i]!]!, weld[indices[i + 1]!]!, weld[indices[i + 2]!]!];
    if (p !== q && q !== r && r !== p) kept.push(p, q, r);
  }
  const triangles = new Uint32Array(kept);
  const count = triangles.length / 3;
  const normals = new Float64Array(count * 3);
  const open = new Map<number, number>();
  const edges: Topology['edges'] = [];
  const size = vertices.length / 3;
  for (let t = 0; t < count; t++) {
    const [p, q, r] = [triangles[t * 3]!, triangles[t * 3 + 1]!, triangles[t * 3 + 2]!];
    const u = [0, 1, 2].map((k) => vertices[q * 3 + k]! - vertices[p * 3 + k]!) as Vec;
    const v = [0, 1, 2].map((k) => vertices[r * 3 + k]! - vertices[p * 3 + k]!) as Vec;
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as Vec;
    const length = Math.hypot(...n) || 1;
    for (let k = 0; k < 3; k++) normals[t * 3 + k] = n[k]! / length;
    for (const [s, e] of [[p, q], [q, r], [r, p]] as const) {
      const other = open.get(e * size + s);
      if (other !== undefined) {
        open.delete(e * size + s);
        edges.push({ a: s, b: e, t1: t, t2: other });
      } else open.set(s * size + e, t);
    }
  }
  return { vertices, triangles, normals, edges };
}

export function project({ vertices, triangles, normals, edges }: Topology, { right, up, toViewer }: Direction): View {
  const count = vertices.length / 3;
  const flat = new Float64Array(count * 3);
  const min: [number, number] = [Infinity, Infinity];
  const max: [number, number] = [-Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const p = [vertices[i * 3]!, vertices[i * 3 + 1]!, vertices[i * 3 + 2]!] as Vec;
    [right, up, toViewer].forEach((axis, k) => { flat[i * 3 + k] = axis[0] * p[0] + axis[1] * p[1] + axis[2] * p[2]; });
    for (const k of [0, 1] as const) {
      min[k] = Math.min(min[k], flat[i * 3 + k]!);
      max[k] = Math.max(max[k], flat[i * 3 + k]!);
    }
  }
  const size = Math.max(max[0] - min[0], max[1] - min[1], 1e-6);
  const depth = depthMap(flat, triangles, min, max, size / PIXELS);

  const facing = (t: number) => normals[t * 3]! * toViewer[0] + normals[t * 3 + 1]! * toViewer[1] + normals[t * 3 + 2]! * toViewer[2] > 1e-6;
  const drawn = edges.flatMap(({ a, b, t1, t2 }) => {
    const [x1, y1, z1, x2, y2, z2] = [...flat.subarray(a * 3, a * 3 + 3), ...flat.subarray(b * 3, b * 3 + 3)] as [number, number, number, number, number, number];
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length < 1e-4) return [];
    const cos = normals[t1 * 3]! * normals[t2 * 3]! + normals[t1 * 3 + 1]! * normals[t2 * 3 + 1]! + normals[t1 * 3 + 2]! * normals[t2 * 3 + 2]!;
    const sharp = cos < SHARP_COS;
    if (!sharp && facing(t1) === facing(t2)) return [];
    return [{ a, b, x1, y1, z1, x2, y2, z2, length, sharp }];
  });

  const center: [number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
  const merger = new LineMerger(center, size);
  drawn.sort((p, q) => q.length - p.length);
  for (const e of drawn) {
    for (const { from, to, hidden } of depth.split(e)) {
      merger.add(e.x1 + (e.x2 - e.x1) * from, e.y1 + (e.y2 - e.y1) * from, e.x1 + (e.x2 - e.x1) * to, e.y1 + (e.y2 - e.y1) * to, hidden, e.sharp);
    }
  }
  return { lines: merger.lines(), circles: findCircles(drawn, flat), min, max };
}

/** 보는 쪽에 가장 가까운 면의 깊이를 격자에 기록해, 선의 어느 부분이 가려졌는지 알아낸다. */
function depthMap(flat: Float64Array, triangles: Uint32Array, min: [number, number], max: [number, number], pixel: number) {
  const width = Math.ceil((max[0] - min[0]) / pixel) + 5;
  const height = Math.ceil((max[1] - min[1]) / pixel) + 5;
  const map = new Float32Array(width * height).fill(-Infinity);
  const px = (i: number) => (flat[i * 3]! - min[0]) / pixel + 2;
  const py = (i: number) => (flat[i * 3 + 1]! - min[1]) / pixel + 2;
  for (let t = 0; t < triangles.length; t += 3) {
    const [i, j, k] = [triangles[t]!, triangles[t + 1]!, triangles[t + 2]!];
    const [ax, ay, bx, by, cx, cy] = [px(i), py(i), px(j), py(j), px(k), py(k)];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area < 1e-9) continue; // 뒷면이나 옆에서 본 면은 가리는 앞면이 따로 있다.
    const [az, bz, cz] = [flat[i * 3 + 2]!, flat[j * 3 + 2]!, flat[k * 3 + 2]!];
    for (let y = Math.ceil(Math.min(ay, by, cy) - 0.5); y + 0.5 <= Math.max(ay, by, cy); y++) {
      for (let x = Math.ceil(Math.min(ax, bx, cx) - 0.5); x + 0.5 <= Math.max(ax, bx, cx); x++) {
        const [qx, qy] = [x + 0.5, y + 0.5];
        const u = ((cx - bx) * (qy - by) - (cy - by) * (qx - bx)) / area;
        const v = ((ax - cx) * (qy - cy) - (ay - cy) * (qx - cx)) / area;
        const w = 1 - u - v;
        if (u < 0 || v < 0 || w < 0) continue;
        const z = u * az + v * bz + w * cz;
        if (z > map[y * width + x]!) map[y * width + x] = z;
      }
    }
  }
  const bias = pixel * 1.5;
  // 윤곽선은 면의 끝에 걸쳐 있으므로, 둘레의 칸 가운데 하나라도 트여 있으면 보이는 것이다.
  const visible = (x: number, y: number, z: number) => {
    const [col, row] = [Math.floor((x - min[0]) / pixel + 2), Math.floor((y - min[1]) / pixel + 2)];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (map[(row + dy) * width + col + dx]! <= z + bias) return true;
    return false;
  };
  return {
    split(e: { x1: number; y1: number; z1: number; x2: number; y2: number; z2: number; length: number }) {
      const steps = Math.max(2, Math.ceil(e.length / pixel));
      const runs: { from: number; to: number; hidden: boolean }[] = [];
      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const hidden = !visible(e.x1 + (e.x2 - e.x1) * t, e.y1 + (e.y2 - e.y1) * t, e.z1 + (e.z2 - e.z1) * t);
        const last = runs.at(-1);
        if (last?.hidden === hidden) last.to = (s + 1) / steps;
        else runs.push({ from: s / steps, to: (s + 1) / steps, hidden });
      }
      // 몇 칸짜리 깜빡임은 계산 오차이므로 옆 구간에 붙인다.
      if (runs.length > 1 && (runs[0]!.to - runs[0]!.from) * steps < 4) {
        runs.shift();
        runs[0]!.from = 0;
      }
      return runs.reduce<typeof runs>((out, run) => {
        const last = out.at(-1);
        if (last && (last.hidden === run.hidden || (run.to - run.from) * steps < 4)) last.to = run.to;
        else out.push(run);
        return out;
      }, []);
    },
  };
}

type Interval = [number, number];

/** 같은 직선 위의 토막을 잇고 겹친 것을 하나로 만든다. 보이는 선과 겹치는 숨은선은 뺀다. */
class LineMerger {
  #records: { dx: number; dy: number; offset: number; seen: Interval[]; hidden: Interval[]; sharp: boolean }[] = [];
  #bins = new Map<string, number[]>();
  #center: [number, number];
  #bin: number;
  #near: number;
  #gap: number;
  constructor(center: [number, number], size: number) {
    this.#center = center;
    this.#bin = size / 50;
    this.#near = Math.max(size * 2e-5, 1e-3);
    this.#gap = (size / PIXELS) * 2;
  }

  add(x1: number, y1: number, x2: number, y2: number, hidden: boolean, sharp: boolean) {
    const [px, py, qx, qy] = [x1 - this.#center[0], y1 - this.#center[1], x2 - this.#center[0], y2 - this.#center[1]];
    let angle = Math.atan2(qy - py, qx - px);
    if (angle < -1e-9) angle += Math.PI;
    if (angle > Math.PI - 1e-9) angle -= Math.PI;
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    const offset = -px * dy + py * dx;
    const turns = Math.round(Math.PI / 0.01);
    const [slot, row] = [Math.round(angle / 0.01), Math.round(offset / this.#bin)];
    let found: number | undefined;
    for (let i = -1; i <= 1 && found === undefined; i++) {
      const wrapped = slot + i < 0 || slot + i >= turns;
      for (let j = -1; j <= 1 && found === undefined; j++) {
        // 수평선은 각도가 0과 π 사이에서 뒤집힐 수 있고, 그때는 거리의 부호도 바뀐다.
        const key = `${(slot + i + turns) % turns},${wrapped ? -row + j : row + j}`;
        found = this.#bins.get(key)?.find((id) => {
          const r = this.#records[id]!;
          return Math.abs(dx * r.dy - dy * r.dx) < 0.01
            && Math.abs(-px * r.dy + py * r.dx - r.offset) < this.#near && Math.abs(-qx * r.dy + qy * r.dx - r.offset) < this.#near;
        });
      }
    }
    if (found === undefined) {
      found = this.#records.push({ dx, dy, offset, seen: [], hidden: [], sharp: false }) - 1;
      const key = `${slot % turns},${row}`;
      this.#bins.set(key, [...(this.#bins.get(key) ?? []), found]);
    }
    const r = this.#records[found]!;
    const ends = [px * r.dx + py * r.dy, qx * r.dx + qy * r.dy].sort((m, n) => m - n) as Interval;
    r[hidden ? 'hidden' : 'seen'].push(ends);
    r.sharp ||= sharp;
  }

  lines(): Line[] {
    return this.#records.flatMap((r) => {
      const seen = this.#join(r.seen);
      const hidden = this.#join(r.hidden).flatMap((h) => {
        let rest: Interval[] = [h];
        for (const s of seen) {
          rest = rest.flatMap(([f, t]): Interval[] => (s[1] <= f || s[0] >= t ? [[f, t]] : [[f, Math.min(t, s[0])], [Math.max(f, s[1]), t]]))
            .filter(([m, n]) => n - m > this.#gap);
        }
        return rest;
      });
      const line = ([from, to]: Interval, isHidden: boolean): Line => {
        const at = (s: number) => [this.#center[0] + r.dx * s - r.dy * r.offset, this.#center[1] + r.dy * s + r.dx * r.offset] as const;
        const [[x1, y1], [x2, y2]] = [at(from), at(to)];
        return { x1, y1, x2, y2, hidden: isHidden, sharp: r.sharp };
      };
      return [...seen.map((s) => line(s, false)), ...hidden.map((h) => line(h, true))];
    });
  }

  #join(list: Interval[]): Interval[] {
    const out: Interval[] = [];
    for (const [from, to] of list.sort((m, n) => m[0] - n[0])) {
      const last = out.at(-1);
      if (last && from <= last[1] + this.#near) last[1] = Math.max(last[1], to);
      else out.push([from, to]);
    }
    return out;
  }
}

/** 선이 고리를 이루고 모든 점이 한 원 위에 있으면 원으로 본다. */
function findCircles(edges: { a: number; b: number }[], flat: Float64Array): Circle[] {
  const next = new Map<number, number[]>();
  for (const { a, b } of edges) {
    next.set(a, [...(next.get(a) ?? []), b]);
    next.set(b, [...(next.get(b) ?? []), a]);
  }
  const seen = new Set<number>();
  const circles: Circle[] = [];
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop: number[] = [];
    const queue = [start];
    seen.add(start);
    let simple = true;
    while (queue.length) {
      const v = queue.pop()!;
      loop.push(v);
      if (next.get(v)!.length !== 2) simple = false;
      for (const n of next.get(v)!) if (!seen.has(n)) { seen.add(n); queue.push(n); }
    }
    if (!simple || loop.length < 12) continue;
    const points = loop.map((v) => [flat[v * 3]!, flat[v * 3 + 1]!] as const);
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    const [x, y] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const radii = points.map((p) => Math.hypot(p[0] - x, p[1] - y));
    const r = Math.max(...radii);
    if (r - Math.min(...radii) > r * 0.006 + 1e-3) continue;
    if (!circles.some((o) => Math.hypot(o.x - x, o.y - y) < r * 0.01 && Math.abs(o.r - r) < r * 0.005)) circles.push({ x, y, r });
  }
  return circles.sort((p, q) => q.r - p.r);
}
