import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BuildResult, MeshData } from './engine/kernel.ts';

/** 바이너리 STL. 슬라이서의 관례대로 단위는 mm, Z가 위쪽이다. */
export function toStl({ positions, indices }: MeshData): ArrayBuffer {
  const triangles = indices.length / 3;
  const buffer = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(buffer);
  view.setUint32(80, triangles, true);
  const [a, b, c, n] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  let at = 84;
  for (let t = 0; t < triangles; t++) {
    a.fromArray(positions, indices[t * 3]! * 3);
    b.fromArray(positions, indices[t * 3 + 1]! * 3);
    c.fromArray(positions, indices[t * 3 + 2]! * 3);
    n.subVectors(b, a).cross(c.clone().sub(a)).normalize();
    for (const v of [n, a, b, c]) {
      view.setFloat32(at, v.x, true);
      view.setFloat32(at + 4, v.y, true);
      view.setFloat32(at + 8, v.z, true);
      at += 12;
    }
    at += 2;
  }
  return buffer;
}

export function partGeometry(mesh: MeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  return toCreasedNormals(geometry, THREE.MathUtils.degToRad(35));
}

/** GLB. 규격대로 단위는 m, Y가 위쪽이 되게 바꾼다. */
export async function toGlb(result: BuildResult): Promise<ArrayBuffer> {
  const root = new THREE.Group();
  root.rotation.x = -Math.PI / 2;
  root.scale.setScalar(0.001);
  for (const part of result.parts) {
    const material = new THREE.MeshStandardMaterial({ color: part.color, roughness: 0.6, metalness: 0 });
    const mesh = new THREE.Mesh(partGeometry(part), material);
    mesh.name = part.name;
    root.add(mesh);
  }
  const scene = new THREE.Scene();
  scene.add(root);
  scene.updateMatrixWorld(true);
  return (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
}
