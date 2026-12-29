import Module from 'manifold-3d';
import type { CrossSection, Manifold, ManifoldToplevel, Vec2, Vec3 } from 'manifold-3d';
import { parameterValues, type ModelSpec } from '../../shared/spec.ts';

export interface MeshData {
  positions: Float32Array;
  indices: Uint32Array;
}
export interface PartResult extends MeshData {
  name: string;
  color: string;
  size: Vec3;
  volume: number;
}
export interface BuildResult {
  parts: PartResult[];
  bounds: { min: Vec3; max: Vec3 };
  /** 모든 부품을 합쳤을 때 서로 떨어져 있는 덩어리의 수 */
  bodies: number;
  /** 모든 부품을 합친 하나의 입체 (요청했을 때만) */
  merged?: MeshData;
}

export type Kernel = ManifoldToplevel;
type Shape = Manifold | CrossSection;

const DEFAULT_COLOR = '#8fb3d9';
const MAX_TRIANGLES = 1_500_000;

export async function createKernel(wasmUrl?: string): Promise<Kernel> {
  const kernel = await (wasmUrl ? Module({ locateFile: () => wasmUrl }) : Module());
  // 4.0에서는 setup이 없어졌지만 이전 버전과 함께 쓰일 때를 대비한다.
  (kernel as { setup?: () => void }).setup?.();
  return kernel;
}

/** AI가 쓰는 모델링 함수. 설명은 server/prompt.ts와 함께 고쳐야 한다. */
export function createApi(kernel: Kernel) {
  const { Manifold, CrossSection } = kernel;
  const quality = { minAngle: 5, minEdgeLength: 0.4 };

  const positive = (label: string, ...values: number[]) => {
    for (const v of values) {
      if (typeof v !== 'number' || !(v > 0) || !Number.isFinite(v)) {
        throw new Error(`${label}: dimensions must be positive finite numbers, got ${v}`);
      }
    }
  };
  const flat = <T>(items: (T | T[])[]) => items.flat() as T[];
  const is3D = (s: Shape): s is Manifold => s instanceof Manifold;
  const check = (label: string, shapes: unknown[]) => {
    if (!shapes.length) throw new Error(`${label}: needs at least one shape`);
    for (const s of shapes) {
      if (!(s instanceof Manifold) && !(s instanceof CrossSection)) throw new Error(`${label}: got a value that is not a shape`);
      if (is3D(s) !== is3D(shapes[0] as Shape)) throw new Error(`${label}: cannot mix 2D sketches and 3D solids`);
    }
    return shapes as Shape[];
  };

  // 2D
  const rect = (w: number, d: number, r = 0): CrossSection => {
    positive('rect', w, d);
    const radius = Math.min(r, Math.min(w, d) / 2 - 1e-3);
    if (!(radius > 0)) return CrossSection.square([w, d], true);
    return CrossSection.square([w - 2 * radius, d - 2 * radius], true).offset(radius, 'Round', 2, quality);
  };
  const circle = (r: number) => (positive('circle', r), CrossSection.circle(r, quality));
  const ngon = (n: number, r: number) => {
    positive('ngon', r);
    if (!Number.isInteger(n) || n < 3) throw new Error('ngon: needs an integer of at least 3 sides');
    return CrossSection.circle(r, n);
  };
  const polygon = (points: Vec2[]) => {
    if (!Array.isArray(points) || points.length < 3) throw new Error('polygon: needs at least 3 [x, y] points');
    const area = points.reduce((sum, [x, y], i) => {
      const [nx, ny] = points[(i + 1) % points.length]!;
      return sum + x * ny - nx * y;
    }, 0);
    // 점의 방향(시계/반시계)에 상관없이 채워진 도형이 되게 한다.
    return new CrossSection([area < 0 ? [...points].reverse() : points]);
  };

  // 2D → 3D
  const extrude = (sketch: CrossSection, h: number, opts: { twist?: number; scaleTop?: number | Vec2 } = {}) => {
    positive('extrude', h);
    const twist = opts.twist ?? 0;
    return sketch.extrude(h, twist ? Math.ceil(Math.abs(twist) / 4) : 0, twist, opts.scaleTop ?? 1);
  };
  const revolve = (sketch: CrossSection, degrees = 360) => sketch.revolve(quality, degrees);

  // 3D
  const box = (w: number, d: number, h: number, opts: { round?: number } = {}) => {
    positive('box', w, d, h);
    const r = Math.min(opts.round ?? 0, Math.min(w, d, h) / 2 - 1e-3);
    if (!(r > 0)) return Manifold.cube([w, d, h], true).translate([0, 0, h / 2]);
    const ball = Manifold.sphere(r, 32);
    const corners: Manifold[] = [];
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [r, h - r]) {
      corners.push(ball.translate([x * (w / 2 - r), y * (d / 2 - r), z]));
    }
    return Manifold.hull(corners);
  };
  const cylinder = (r: number, h: number, opts: { top?: number; round?: number } = {}) => {
    positive('cylinder', r, h);
    const round = opts.round ?? 0;
    if (round > 0) {
      if (opts.top !== undefined) throw new Error('cylinder: `top` and `round` cannot be combined');
      const half = CrossSection.square([r, h]);
      return rect(2 * r, h, round).translate([0, h / 2]).intersect(half).revolve(quality);
    }
    return Manifold.cylinder(h, r, opts.top ?? r, quality);
  };
  const sphere = (r: number) => (positive('sphere', r), Manifold.sphere(r, quality));
  const torus = (R: number, r: number) => {
    positive('torus', R, r);
    if (r >= R) throw new Error('torus: tube radius must be smaller than ring radius');
    return circle(r).translate([R, 0]).revolve(quality);
  };
  const tube = (points: Vec3[], r: number, opts: { smooth?: boolean; closed?: boolean } = {}) => {
    positive('tube', r);
    if (!Array.isArray(points) || points.length < 2) throw new Error('tube: needs at least 2 [x, y, z] points');
    const path = opts.smooth === false ? points : smoothPath(points, opts.closed ?? false);
    const ball = Manifold.sphere(r, 24);
    const balls = path.map((p) => ball.translate(p));
    const count = opts.closed ? path.length : path.length - 1;
    const links: Manifold[] = [];
    for (let i = 0; i < count; i++) links.push(Manifold.hull([balls[i]!, balls[(i + 1) % balls.length]!]));
    return Manifold.union(links);
  };

  // 조합
  const union = (...items: (Shape | Shape[])[]) => {
    const s = check('union', flat(items));
    return is3D(s[0]!) ? Manifold.union(s as Manifold[]) : CrossSection.union(s as CrossSection[]);
  };
  const subtract = (base: Shape, ...items: (Shape | Shape[])[]) => {
    const s = check('subtract', [base, ...flat(items)]);
    return is3D(s[0]!) ? Manifold.difference(s as Manifold[]) : CrossSection.difference(s as CrossSection[]);
  };
  const intersect = (...items: (Shape | Shape[])[]) => {
    const s = check('intersect', flat(items));
    return is3D(s[0]!) ? Manifold.intersection(s as Manifold[]) : CrossSection.intersection(s as CrossSection[]);
  };
  const hull = (...items: (Shape | Shape[])[]) => {
    const s = check('hull', flat(items));
    return is3D(s[0]!) ? Manifold.hull(s as Manifold[]) : CrossSection.hull(s as CrossSection[]);
  };
  const part = (name: string, shape: Manifold, color = DEFAULT_COLOR) => ({ name, shape, color });

  return {
    rect, circle, ngon, polygon, extrude, revolve,
    box, cylinder, sphere, torus, tube,
    union, subtract, intersect, hull, part,
  };
}

/** Catmull-Rom 보간 */
function smoothPath(points: Vec3[], closed: boolean): Vec3[] {
  if (points.length < 3) return points;
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n]! : points[Math.max(0, Math.min(n - 1, i))]!);
  const steps = Math.max(4, Math.min(12, Math.ceil(96 / n)));
  const out: Vec3[] = [];
  const spans = closed ? n : n - 1;
  for (let i = 0; i < spans; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push([0, 1, 2].map((k) => {
        const [p0, p1, p2, p3] = [a[k]!, b[k]!, c[k]!, d[k]!];
        return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3);
      }) as Vec3);
    }
  }
  if (!closed) out.push(points[n - 1]!);
  return out;
}

/** 모델 코드를 실행해 부품 메시를 만든다. 실패하면 AI가 읽을 수 있는 오류를 던진다. */
export function runModel(kernel: Kernel, spec: ModelSpec, opts: { merged?: boolean } = {}): BuildResult {
  const { Manifold } = kernel;
  const api = createApi(kernel);
  const fn = new Function('p', ...Object.keys(api), `"use strict";\n${spec.code}`);
  const returned: unknown = fn(Object.freeze(parameterValues(spec)), ...Object.values(api));

  const list = Array.isArray(returned) ? returned : [returned];
  if (!list.length) throw new Error('The code returned no parts.');
  const names = new Set<string>();
  const solids: Manifold[] = [];
  let triangles = 0;

  const parts = list.map((item): PartResult => {
    const { name, shape, color } = (item ?? {}) as { name?: unknown; shape?: unknown; color?: unknown };
    if (typeof name !== 'string' || !(shape instanceof Manifold)) {
      throw new Error('The code must `return` an array of part(name, solid, color) values.');
    }
    if (names.has(name)) throw new Error(`Two parts are named "${name}"; part names must be unique.`);
    names.add(name);
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
      throw new Error(`Part "${name}": color must be a hex string like "#rrggbb".`);
    }
    const status = shape.status();
    if (status !== 'NoError') throw new Error(`Part "${name}" has invalid geometry: ${status}`);
    if (shape.isEmpty()) throw new Error(`Part "${name}" is empty (everything was cut away, or a boolean had no overlap).`);
    triangles += shape.numTri();
    if (triangles > MAX_TRIANGLES) throw new Error(`The model has more than ${MAX_TRIANGLES} triangles; simplify it.`);
    solids.push(shape);
    const { min, max } = shape.boundingBox();
    return {
      name, color, ...meshOf(shape),
      size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
      volume: shape.volume(),
    };
  });

  const all = Manifold.union(solids);
  const box = all.boundingBox();
  return {
    parts,
    bounds: { min: [...box.min] as Vec3, max: [...box.max] as Vec3 },
    bodies: all.decompose().length,
    ...(opts.merged ? { merged: meshOf(all) } : {}),
  };
}

function meshOf(solid: Manifold): MeshData {
  const mesh = solid.getMesh();
  const stride = mesh.numProp;
  const count = mesh.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) positions[i * 3 + k] = mesh.vertProperties[i * stride + k]!;
  }
  return { positions, indices: new Uint32Array(mesh.triVerts) };
}
