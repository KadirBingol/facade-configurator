import * as THREE from "three";
import type { SectionRing } from "../core/types";

/** Profile section (mm) -> unit-length extrusion along +z (m). Instances scale z to the member length. */
export function sectionGeometry(rings: SectionRing[]): THREE.BufferGeometry {
  const shapes = rings.map(r => {
    const s = new THREE.Shape(r.outer.map(([x, y]) => new THREE.Vector2(x / 1000, y / 1000)));
    s.holes = r.holes.map(h => new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x / 1000, y / 1000))));
    return s;
  });
  const g = new THREE.ExtrudeGeometry(shapes, { depth: 1, bevelEnabled: false, curveSegments: 1, steps: 1 });
  g.computeVertexNormals();
  return g;
}

const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _m = new THREE.Matrix4();

/** Matrix placing a section member from a to b: section y -> `inward` (depth), section x -> inward × dir,
 *  extrusion z -> dir. `shift` moves the section origin along the depth (m). */
export function memberMatrix(a: THREE.Vector3, b: THREE.Vector3, inward: THREE.Vector3, shift = 0): THREE.Matrix4 {
  _z.subVectors(b, a);
  const len = _z.length();
  _z.normalize();
  _y.copy(inward).addScaledVector(_z, -inward.dot(_z)).normalize();
  _x.crossVectors(_y, _z).normalize();
  _m.makeBasis(_x, _y, _z).scale(new THREE.Vector3(1, 1, len));
  _m.setPosition(a.x + _y.x * shift, a.y + _y.y * shift, a.z + _y.z * shift);
  return _m.clone();
}

/** Collects member matrices per profile and turns them into InstancedMeshes, one per material. */
export class MemberBatch {
  private mats = new Map<string, THREE.Matrix4[]>();
  add(key: string, m: THREE.Matrix4) {
    (this.mats.get(key) ?? this.mats.set(key, []).get(key)!).push(m);
  }
  build(geoms: Map<string, Record<string, THREE.BufferGeometry>>, materials: Record<string, THREE.Material>, parent: THREE.Object3D) {
    for (const [key, list] of this.mats) {
      const parts = geoms.get(key);
      if (!parts) continue;
      for (const [mat, geom] of Object.entries(parts)) {
        const mesh = new THREE.InstancedMesh(geom, materials[mat] ?? materials.aluminium, list.length);
        list.forEach((m, i) => mesh.setMatrixAt(i, m));
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.name = `${key}:${mat}`;
        parent.add(mesh);
      }
    }
  }
}
