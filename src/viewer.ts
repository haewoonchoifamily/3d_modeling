import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BuildResult } from './engine/kernel.ts';
import { partGeometry } from './export.ts';

const MAT = 0x2c6657;
const SELECT = 0xffb000;
const SHOT = { width: 960, height: 720 };

/** 재단 매트 위에 모델을 올려 보여주는 3D 화면 */
export class Viewer {
  onSelect: (name: string | null) => void = () => {};

  #host: HTMLElement;
  #renderer: THREE.WebGLRenderer;
  #scene = new THREE.Scene();
  #camera = new THREE.PerspectiveCamera(35, 1, 0.1, 10_000);
  #controls: OrbitControls;
  #sun = new THREE.DirectionalLight(0xffffff, 2.2);
  #model = new THREE.Group();
  #stage = new THREE.Group();
  #dims = new THREE.Group();
  #labels: { el: HTMLElement; at: THREE.Vector3 }[] = [];
  #bounds: THREE.Box3 | null = null;
  #selected: string | null = null;
  #queued = false;

  constructor(host: HTMLElement) {
    this.#host = host;
    this.#renderer = new THREE.WebGLRenderer({ antialias: true });
    this.#renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.#renderer.shadowMap.enabled = true;
    this.#renderer.toneMapping = THREE.NoToneMapping;
    host.prepend(this.#renderer.domElement);

    this.#scene.background = new THREE.Color(0xdde5e0);
    this.#camera.up.set(0, 0, 1);
    this.#controls = new OrbitControls(this.#camera, this.#renderer.domElement);
    this.#controls.maxPolarAngle = Math.PI * 0.95;
    this.#controls.addEventListener('change', () => this.#draw());

    this.#sun.castShadow = true;
    this.#sun.shadow.mapSize.set(2048, 2048);
    this.#sun.shadow.normalBias = 0.4;
    const fill = new THREE.DirectionalLight(0xdfe9ff, 0.8);
    fill.position.set(1, 0.6, 0.4);
    this.#scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c4bd, 1.7), this.#sun, this.#sun.target, fill, this.#model, this.#stage, this.#dims);

    this.#listenForPicks();
    new ResizeObserver(() => this.#resize()).observe(host);
    this.#layStage(new THREE.Box3(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 60)));
    this.#frame(new THREE.Box3(new THREE.Vector3(-70, -70, 0), new THREE.Vector3(70, 70, 40)));
    this.#resize();
  }

  /** 모델을 바꾼다. 시점은 처음이거나 크기가 크게 달라졌을 때만 다시 맞춘다. */
  show(result: BuildResult | null) {
    this.#dispose(this.#model);
    const before = this.#bounds;
    this.#bounds = null;
    if (result) {
      for (const part of result.parts) {
        const mesh = new THREE.Mesh(
          partGeometry(part),
          new THREE.MeshStandardMaterial({ color: part.color, roughness: 0.55, metalness: 0.02 }),
        );
        mesh.name = part.name;
        mesh.castShadow = mesh.receiveShadow = true;
        this.#model.add(mesh);
      }
      const box = new THREE.Box3(new THREE.Vector3(...result.bounds.min), new THREE.Vector3(...result.bounds.max));
      this.#bounds = box;
      this.#layStage(box);
      const [size, old] = [diagonal(box), before && diagonal(before)];
      if (!old || size / old > 1.4 || size / old < 0.6) this.#frame(box);
    }
    this.#layDimensions();
    this.select(this.#model.children.some((m) => m.name === this.#selected) ? this.#selected : null);
  }

  select(name: string | null) {
    const changed = name !== this.#selected;
    this.#selected = name;
    this.#paintSelection(true);
    this.#draw();
    if (changed) this.onSelect(name);
  }

  resetView() {
    if (this.#bounds) this.#frame(this.#bounds);
  }

  /** AI가 결과를 눈으로 확인할 네 방향 그림 (입체, 앞, 오른쪽, 위) */
  capture(): string {
    const box = this.#bounds ?? new THREE.Box3();
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(diagonal(box) / 2, 1);
    const { width, height } = SHOT;
    const views: [THREE.Vector3, THREE.Vector3][] = [
      [new THREE.Vector3(0.9, -1.2, 0.8), new THREE.Vector3(0, 0, 1)],
      [new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1)],
      [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)],
      [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0)],
    ];
    const r = this.#renderer;
    const ratio = r.getPixelRatio();
    const background = this.#scene.background;
    this.#stage.visible = this.#dims.visible = false;
    this.#scene.background = new THREE.Color(0xffffff);
    this.#paintSelection(false);
    r.setPixelRatio(1);
    r.setSize(width, height, false);
    r.setScissorTest(true);
    const aspect = width / height;
    views.forEach(([direction, up], i) => {
      const half = radius * 1.06;
      const camera = i === 0
        ? new THREE.PerspectiveCamera(30, aspect, radius * 0.1, radius * 20)
        : new THREE.OrthographicCamera(-half * aspect, half * aspect, half, -half, radius * 0.1, radius * 20);
      camera.up.copy(up);
      camera.position.copy(center).addScaledVector(direction.normalize(), i === 0 ? half / Math.sin(Math.PI / 12) : radius * 5);
      camera.lookAt(center);
      const [x, y] = [(i % 2) * (width / 2), i < 2 ? height / 2 : 0];
      r.setViewport(x, y, width / 2, height / 2);
      r.setScissor(x, y, width / 2, height / 2);
      r.render(this.#scene, camera);
    });
    const image = r.domElement.toDataURL('image/jpeg', 0.85);
    r.setScissorTest(false);
    r.setPixelRatio(ratio);
    this.#scene.background = background;
    this.#stage.visible = this.#dims.visible = true;
    this.#paintSelection(true);
    this.#resize();
    return image.slice(image.indexOf(',') + 1);
  }

  #paintSelection(on: boolean) {
    for (const mesh of this.#model.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]) {
      const hit = on && mesh.name === this.#selected;
      mesh.material.emissive.set(hit ? SELECT : 0);
      mesh.material.emissiveIntensity = hit ? 0.45 : 0;
    }
  }

  #listenForPicks() {
    const canvas = this.#renderer.domElement;
    let down: PointerEvent | null = null;
    canvas.addEventListener('pointerdown', (e) => { down = e.isPrimary && e.button === 0 ? e : null; });
    canvas.addEventListener('pointerup', (e) => {
      if (!down || !e.isPrimary || Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > 5) return;
      const rect = canvas.getBoundingClientRect();
      const point = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((e.clientY - rect.top) / rect.height) * 2);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(point, this.#camera);
      const name = ray.intersectObjects(this.#model.children, false)[0]?.object.name ?? null;
      this.select(name === this.#selected ? null : name);
    });
  }

  /** 모델 크기에 맞춘 매트와 10mm(큰 모델은 100mm) 눈금 */
  #layStage(box: THREE.Box3) {
    this.#dispose(this.#stage);
    const reach = Math.max(-box.min.x, -box.min.y, box.max.x, box.max.y, box.max.z * 0.6, 20);
    const cell = 10 ** Math.max(0, Math.ceil(Math.log10(reach / 12)));
    const half = Math.ceil((reach * 1.5) / cell) * cell;
    const z = Math.min(0, box.min.z) - reach * 0.002;
    const mat = new THREE.Mesh(new THREE.PlaneGeometry(half * 2, half * 2), new THREE.MeshStandardMaterial({ color: MAT, roughness: 0.95 }));
    mat.receiveShadow = true;
    mat.position.z = z;
    const lines = (step: number, opacity: number) => {
      const points: number[] = [];
      for (let v = -half; v <= half + 1e-6; v += step) points.push(v, -half, 0, v, half, 0, -half, v, 0, half, v, 0);
      const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
      const grid = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0xd9f2dc, transparent: true, opacity }));
      grid.position.z = z + reach * 0.001;
      return grid;
    };
    this.#stage.add(mat, lines(cell, 0.16), lines(cell * 5, 0.32));

    const size = Math.max(diagonal(box), half);
    this.#sun.position.set(-size * 0.8, -size * 1.1, size * 1.8);
    const cam = this.#sun.shadow.camera;
    cam.left = cam.bottom = -size * 1.3;
    cam.right = cam.top = size * 1.3;
    cam.far = size * 5;
    cam.updateProjectionMatrix();
  }

  /** 도면처럼 가로·세로·높이를 재는 선 */
  #layDimensions() {
    this.#dispose(this.#dims);
    for (const { el } of this.#labels) el.remove();
    this.#labels = [];
    const box = this.#bounds;
    if (!box) return;
    const { min, max } = box;
    const gap = Math.max(diagonal(box) * 0.07, 3);
    const tick = gap * 0.35;
    const z = Math.min(0, min.z) + gap * 0.05;
    const points: number[] = [];
    const add = (a: THREE.Vector3, b: THREE.Vector3, t: THREE.Vector3, value: number, name: string) => {
      points.push(...a.toArray(), ...b.toArray());
      for (const p of [a, b]) points.push(...p.clone().sub(t).toArray(), ...p.clone().add(t).toArray());
      const el = document.createElement('span');
      el.className = 'dim';
      el.textContent = formatMm(value);
      el.title = name;
      this.#host.append(el);
      this.#labels.push({ el, at: a.clone().lerp(b, 0.5) });
    };
    const v = (x: number, y: number, h: number) => new THREE.Vector3(x, y, h);
    add(v(min.x, min.y - gap, z), v(max.x, min.y - gap, z), v(0, tick, 0), max.x - min.x, '가로');
    add(v(max.x + gap, min.y, z), v(max.x + gap, max.y, z), v(tick, 0, 0), max.y - min.y, '세로');
    add(v(min.x - gap, min.y - gap, min.z), v(min.x - gap, min.y - gap, max.z), v(tick, 0, 0), max.z - min.z, '높이');
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    this.#dims.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0xffe08a })));
  }

  #frame(box: THREE.Box3) {
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(diagonal(box) / 2, 1);
    const half = THREE.MathUtils.degToRad(this.#camera.fov / 2);
    const fit = Math.atan(Math.tan(half) * Math.min(1, this.#camera.aspect));
    const distance = (radius * 1.3) / Math.sin(fit);
    this.#controls.target.copy(center);
    this.#camera.position.copy(center).add(new THREE.Vector3(0.75, -1.3, 0.85).normalize().multiplyScalar(distance));
    this.#camera.near = distance / 100;
    this.#camera.far = distance * 30;
    this.#camera.updateProjectionMatrix();
    this.#controls.update();
    this.#draw();
  }

  #resize() {
    const { clientWidth: w, clientHeight: h } = this.#host;
    if (!w || !h) return;
    const aspect = this.#camera.aspect;
    this.#renderer.setSize(w, h);
    this.#camera.aspect = w / h;
    this.#camera.updateProjectionMatrix();
    if (Math.abs(aspect - w / h) > 0.3 && this.#bounds) this.#frame(this.#bounds);
    this.#render(); // 크기를 바꾸면 화면이 지워지므로 바로 다시 그린다.
  }

  #draw() {
    if (this.#queued) return;
    this.#queued = true;
    requestAnimationFrame(() => { this.#queued = false; this.#render(); });
  }

  #render() {
    this.#renderer.render(this.#scene, this.#camera);
    const { clientWidth: w, clientHeight: h } = this.#host;
    for (const { el, at } of this.#labels) {
      const p = at.clone().project(this.#camera);
      el.hidden = p.z > 1;
      el.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px) translate(-50%, -50%)`;
    }
  }

  #dispose(group: THREE.Group) {
    for (const child of [...group.children] as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[]) {
      child.geometry.dispose();
      child.material.dispose();
      group.remove(child);
    }
  }
}

const diagonal = (box: THREE.Box3) => box.getSize(new THREE.Vector3()).length();
export const formatMm = (v: number) => `${+v.toFixed(1)} mm`;
