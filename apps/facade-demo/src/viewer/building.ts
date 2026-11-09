// Builds the D-plan building from the layout and the rules result: slabs with perforated fascias,
// CW 86-EF element joints (real extruded sections), glass, CP 130 doors on the ground floor, interior hints.
import * as THREE from "three";
import type { Catalog, Inputs } from "../core/types";
import { SLAB_T, outline, type Bay, type Layout, type PlanShape } from "../core/layout";
import type { Result } from "../core/rules";
import { DOOR } from "../core/rules";
import { MemberBatch, memberMatrix } from "./sections";

const SLAB_TOP = 0.05;         // slab top above floor level (m)
const JOINT = 0.086;           // element joint visible width (m)
const GLASS_OUT = 0.025;       // glass centre this far outside the mullion's outer face (catalogue detail 001001)

export interface Mats {
  profile: Record<string, THREE.Material>;   // aluminium (coated), polyamide, insulation
  glass: THREE.Material;
  slab: THREE.Material;
  blind: THREE.Material;
  ceiling: THREE.Material;
  fascia: THREE.Material;
  balustrade: THREE.Material;
  light: THREE.Material;
  core: THREE.Material;
  cap: THREE.Material;
  joint: THREE.Material;
}

const UP = new THREE.Vector3(0, 1, 0);
const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function boxInstances(mat: THREE.Material, list: THREE.Matrix4[], name: string, cast = true): THREE.InstancedMesh | null {
  if (!list.length) return null;
  const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, list.length);
  list.forEach((x, i) => m.setMatrixAt(i, x));
  m.castShadow = cast;
  m.receiveShadow = true;
  m.name = name;
  return m;
}

/** tiny deterministic per-pane tilt: real glazing is never perfectly coplanar, so each pane mirrors the sky slightly differently */
function wobble(c: THREE.Vector3, amp = 0.004) {
  return new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler((hash(c, 1) * 2 - 1) * amp, (hash(c, 2) * 2 - 1) * amp, 0));
}

/** deterministic 0..1 from a position (stable between rebuilds) */
function hash(c: THREE.Vector3, k: number) {
  const s = Math.sin(c.x * 12.9898 + c.y * 78.233 + c.z * 37.719 + k) * 43758.5453;
  return s - Math.floor(s);
}

/** box centred at c with size (sx along t, sy up, sz along n) */
function panel(c: THREE.Vector3, t: THREE.Vector3, n: THREE.Vector3, sx: number, sy: number, sz: number, tilt = false) {
  // keep the basis right-handed (instanced meshes don't flip faces for mirrored matrices)
  let x = t.clone();
  const z = new THREE.Vector3().crossVectors(x, UP);
  if (z.dot(n) < 0) { x = x.negate(); z.negate(); }
  const m = new THREE.Matrix4().makeBasis(x, UP, z);
  if (tilt) m.multiply(wobble(c));
  m.scale(v3(sx, sy, sz));
  m.setPosition(c);
  return m;
}

function planShape(p: PlanShape, off: number): THREE.Shape {
  // shape y = -z so that rotateX(-90°) lands it on the x-z plane with the right orientation
  return new THREE.Shape(outline(p, off).map(([x, z]) => new THREE.Vector2(x, -z)));
}

function slabMesh(p: PlanShape, off: number, y: number, thick: number, mat: THREE.Material) {
  const g = new THREE.ExtrudeGeometry(planShape(p, off), { depth: thick, bevelEnabled: false, curveSegments: 1 });
  g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, mat);
  m.position.y = y;
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** vertical strip along a polyline (fascia, balustrade); u in metres for tiling textures */
function strip(pts: [number, number][], y0: number, y1: number, mat: THREE.Material, closed = false) {
  const p = closed ? [...pts, pts[0]] : pts;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  let u = 0;
  p.forEach(([x, z], i) => {
    if (i) u += Math.hypot(x - p[i - 1][0], z - p[i - 1][1]);
    pos.push(x, y0, z, x, y1, z);
    uv.push(u, 0, u, y1 - y0);
    if (i) { const a = 2 * (i - 1); idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true;
  return m;
}

function insidePlan(p: PlanShape, x: number, z: number, inset: number) {
  if (x < p.x0 + inset) return false;
  if (x <= p.ls) return Math.abs(z) <= p.r - inset;
  return (x - p.ls) ** 2 + z * z <= (p.r - inset) ** 2;
}

export function buildBuilding(cat: Catalog, inp: Inputs, lay: Layout, res: Result,
  geoms: Map<string, Record<string, THREE.BufferGeometry>>, mats: Mats): THREE.Group {
  const root = new THREE.Group();
  const batch = new MemberBatch();
  const glass: THREE.Matrix4[] = [], caps: THREE.Matrix4[] = [], joints: THREE.Matrix4[] = [], lights: THREE.Matrix4[] = [];
  const blinds: THREE.Matrix4[] = [];
  const mullion = res.variant?.variant.mullion ?? "007.0100";
  const gt = (res.glass?.thickness_mm ?? 28) / 1000;
  const capOut = GLASS_OUT + gt / 2 + 0.012;

  for (const s of lay.storeys) {
    const yb = s.y0 + (s.index === 0 ? 0 : SLAB_TOP);
    const yt = s.y0 + s.height - (SLAB_T - SLAB_TOP);
    const bays = s.ring.bays;
    // vertical element joints
    s.ring.vertices.forEach((v, i) => {
      const inward = v3(-v.nx, 0, -v.nz);
      const prev = bays[(i - 1 + bays.length) % bays.length], cur = bays[i];
      const key = prev.door && cur.door ? DOOR.frame : mullion;
      if (key === DOOR.frame) return; // between two door bays the door frames meet
      batch.add(mullion, memberMatrix(v3(v.x, yb, v.z), v3(v.x, yt, v.z), inward, GLASS_OUT));
      const out = v3(v.nx, 0, v.nz), t = v3(-v.nz, 0, v.nx);
      const c = v3(v.x, (yb + yt) / 2, v.z).addScaledVector(out, inp.look === "CG" ? capOut : GLASS_OUT);
      if (inp.look === "CG") caps.push(panel(c, t, out, JOINT, yt - yb, 0.024));
      else joints.push(panel(c, t, out, 0.022, yt - yb, gt * 0.9));
    });
    for (const b of bays) {
      if (b.door) { addDoor(b, yb, yt, s.index, res, batch, glass, gt); continue; }
      addBay(b, yb, yt, mullion, batch, glass, caps, joints, gt, capOut, inp.look);
      // roller blinds: some panes have them part-way down, like an occupied office
      const mid = v3((b.ax + b.bx) / 2, yt, (b.az + b.bz) / 2);
      if (s.index > 0 && hash(mid, 3) < 0.35) {
        const drop = (yt - yb - 0.2) * (0.15 + 0.75 * hash(mid, 4) ** 1.5);
        const n = v3(b.nx, 0, b.nz), t = v3(b.bx - b.ax, 0, b.bz - b.az).normalize();
        blinds.push(panel(mid.clone().setY(yt - 0.1 - drop / 2).addScaledVector(n, -0.16), t, n, b.width - 0.12, drop, 0.01));
      }
    }
    // ceiling lights under the slab above (warm interior like the reference)
    const p = s.plan;
    // indoor ceiling just under the slab: darker than the outdoor soffit (see the ceiling material)
    const ceil = new THREE.Mesh(new THREE.ShapeGeometry(planShape(p, -0.25), 1).rotateX(-Math.PI / 2), mats.ceiling);
    ceil.position.y = yt - 0.005;
    root.add(ceil);
    for (let x = p.x0 + 2; x < p.ls + p.r - 2; x += 3.2)
      for (let z = -p.r + 2.2; z <= p.r - 2.2; z += 3.2)
        if (insidePlan(p, x, z, 2)) lights.push(panel(v3(x, yt - 0.02, z), v3(1, 0, 0), v3(0, 0, 1), 1.4, 0.03, 0.3));
    // deep floor plate: a dark volume set back from the facade (cores, partitions, furniture), so the glass
    // never shows the sky through the building and the reflections keep their contrast
    const inset = Math.min(4.5, p.r * 0.5);
    if (p.r - inset > 0.5) root.add(slabMesh(p, -inset, yb, yt - yb - 0.02, mats.core));
  }

  // slabs with perforated fascia; terrace balustrade where the top floor steps back
  for (const sl of lay.slabs) {
    root.add(slabMesh(sl.plan, sl.projection, sl.y - (SLAB_T - SLAB_TOP), SLAB_T, mats.slab));
    root.add(strip(outline(sl.plan, sl.projection + 0.015), sl.y - (SLAB_T - SLAB_TOP) - 0.22, sl.y + SLAB_TOP + 0.03, mats.fascia, true));
    if (sl.terrace) {
      const top = lay.storeys[lay.storeys.length - 1].plan;
      const edge = outline(sl.plan, sl.projection - 0.12).filter(([x]) => x > top.ls - 0.5);
      root.add(strip(edge, sl.y + SLAB_TOP, sl.y + SLAB_TOP + 1.1, mats.balustrade));
    }
  }
  // ground floor plinth slab
  root.add(slabMesh(lay.plan, 0.6, -0.15, 0.15, mats.slab));

  batch.build(geoms, mats.profile, root);
  for (const m of [boxInstances(mats.glass, glass, "glass", false), boxInstances(mats.cap, caps, "caps"),
    boxInstances(mats.joint, joints, "sg-joints"), boxInstances(mats.light, lights, "lights", false), boxInstances(mats.blind, blinds, "blinds", false)]) if (m) root.add(m);
  void cat;
  return root;
}

function addBay(b: Bay, yb: number, yt: number, mullion: string, batch: MemberBatch, glass: THREE.Matrix4[],
  caps: THREE.Matrix4[], joints: THREE.Matrix4[], gt: number, capOut: number, look: Inputs["look"]) {
  const t = v3(b.bx - b.ax, 0, b.bz - b.az).normalize(), n = v3(b.nx, 0, b.nz), inward = n.clone().negate();
  const a = v3(b.ax, 0, b.az).addScaledVector(t, JOINT / 2), e = v3(b.bx, 0, b.bz).addScaledVector(t, -JOINT / 2);
  // stack joints at the bottom and top of the element (section x is vertical here)
  for (const y of [yb + JOINT / 2, yt - JOINT / 2]) {
    batch.add(mullion, memberMatrix(a.clone().setY(y), e.clone().setY(y), inward, GLASS_OUT));
    const c = a.clone().add(e).multiplyScalar(0.5).setY(y);
    if (look === "CG") caps.push(panel(c.clone().addScaledVector(n, capOut), t, n, b.width - JOINT, JOINT, 0.024));
    else joints.push(panel(c.clone().addScaledVector(n, GLASS_OUT), t, n, b.width - JOINT, 0.022, gt * 0.9));
  }
  const c = a.clone().add(e).multiplyScalar(0.5).setY((yb + yt) / 2).addScaledVector(n, GLASS_OUT);
  glass.push(panel(c, t, n, b.width - JOINT + 0.03, yt - yb - 2 * JOINT + 0.03, gt, true));
}

function addDoor(b: Bay, yb: number, yt: number, storey: number, res: Result, batch: MemberBatch, glass: THREE.Matrix4[], gt: number) {
  if (storey !== 0) return;
  const t = v3(b.bx - b.ax, 0, b.bz - b.az).normalize(), n = v3(b.nx, 0, b.nz), inward = n.clone().negate();
  const a = v3(b.ax, yb, b.az), e = v3(b.bx, yb, b.bz);
  const ventH = res.door?.ventHeight ?? 2.5;
  const top = Math.min(yb + ventH + 0.1, yt);
  const F = DOOR.frame, V = DOOR.vent;
  // outer frame (depth 130 mm), set back so it lines up with the curtain wall glass
  const corners = [a, e, e.clone().setY(top), a.clone().setY(top)];
  for (let i = 0; i < 4; i++) batch.add(F, memberMatrix(corners[i], corners[(i + 1) % 4], inward, 0));
  // two sliding vents on separate tracks (XO), overlapping in the middle
  const w = b.width / 2 + 0.05;
  for (let k = 0; k < 2; k++) {
    const s0 = k === 0 ? 0.05 : b.width - w - 0.05;
    const p0 = a.clone().addScaledVector(t, s0).setY(yb + 0.06), p1 = p0.clone().addScaledVector(t, w);
    const p2 = p1.clone().setY(top - 0.06), p3 = p0.clone().setY(top - 0.06);
    const depth = k === 0 ? 0.02 : 0.075;
    const vc = [p0, p1, p2, p3];
    for (let i = 0; i < 4; i++) batch.add(V, memberMatrix(vc[i], vc[(i + 1) % 4], inward, depth));
    const c = p0.clone().add(p2).multiplyScalar(0.5).addScaledVector(inward, depth + 0.045);
    glass.push(panel(c, t, n, w - 0.1, top - yb - 0.22, gt, true));
  }
  // fixed glass above the door when the ground floor is taller than a vent can be
  if (yt - top > 0.25) {
    const c = a.clone().add(e).multiplyScalar(0.5).setY((top + yt) / 2).addScaledVector(n, GLASS_OUT);
    glass.push(panel(c, t, n, b.width - JOINT, yt - top - 0.05, gt, true));
    batch.add(F, memberMatrix(a.clone().setY(yt - 0.02), e.clone().setY(yt - 0.02), inward, 0));
  }
}
