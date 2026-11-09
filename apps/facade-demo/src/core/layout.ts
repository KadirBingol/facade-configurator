// "D" plan building: a rectangle with a half-circle at the +x end. Plan coordinates are (x, z),
// y is up. The facade line is divided into bays at the mullion module; each storey gets its own ring.
import type { Inputs } from "./types";

export type Edge = "front" | "arc" | "back" | "end";

export interface Vertex { x: number; z: number; nx: number; nz: number } // mullion position + outward normal
export interface Bay {
  ax: number; az: number; bx: number; bz: number;   // ends (mullion axes)
  width: number;
  nx: number; nz: number;                           // outward normal
  edge: Edge;
  door: boolean;                                    // CP 130 sliding door bay
}
export interface Ring { vertices: Vertex[]; bays: Bay[] }

export interface Storey {
  index: number;            // 0 = ground floor
  y0: number;               // floor level (m)
  height: number;           // floor to floor (m)
  ring: Ring;
  plan: PlanShape;
}

export interface PlanShape { x0: number; ls: number; r: number } // rectangle x0..ls, arc centre (ls, 0), radius r

export interface Slab { y: number; plan: PlanShape; projection: number; terrace: boolean }

export interface Layout {
  storeys: Storey[];
  slabs: Slab[];
  height: number;
  plan: PlanShape;
  maxBay: number;           // widest curtain-wall bay (m), used by the checks
  doorBay: number;          // door bay width (m), 0 when no doors
}

export const SLAB_T = 0.32;        // slab thickness (m)
export const SLAB_PROJECTION = 1.4; // slabs project beyond the facade like the reference image (m)
export const SETBACK = 6.0;         // top floor setback at the arc end (m)

function edgeBays(ax: number, az: number, bx: number, bz: number, n: number, edge: Edge, door = false): Bay[] {
  const out: Bay[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = i / n, t1 = (i + 1) / n;
    out.push(makeBay(ax + (bx - ax) * t0, az + (bz - az) * t0, ax + (bx - ax) * t1, az + (bz - az) * t1, edge, door));
  }
  return out;
}

let centre = { x: 0, z: 0 };
function makeBay(ax: number, az: number, bx: number, bz: number, edge: Edge, door: boolean): Bay {
  const dx = bx - ax, dz = bz - az, w = Math.hypot(dx, dz);
  let nx = dz / w, nz = -dx / w;
  // outward = away from the plan centre (the plan is convex)
  if ((ax + bx) / 2 * nx - centre.x * nx + (az + bz) / 2 * nz - centre.z * nz < 0) { nx = -nx; nz = -nz; }
  return { ax, az, bx, bz, width: w, nx, nz, edge, door };
}

/** Divide the plan outline into bays. doorModule > 0 makes the front edge door bays of that width. */
export function ring(p: PlanShape, module: number, doorModule = 0): Ring {
  const { x0, ls, r } = p;
  centre = { x: (x0 + ls) / 2, z: 0 };
  const straight = ls - x0;
  const bays: Bay[] = [];
  if (doorModule > 0) bays.push(...edgeBays(x0, -r, ls, -r, Math.max(1, Math.round(straight / doorModule)), "front", true));
  else bays.push(...edgeBays(x0, -r, ls, -r, Math.max(1, Math.round(straight / module)), "front"));
  const na = Math.max(2, Math.ceil((Math.PI * r) / module));
  for (let i = 0; i < na; i++) {
    const t0 = -Math.PI / 2 + (Math.PI * i) / na, t1 = -Math.PI / 2 + (Math.PI * (i + 1)) / na;
    bays.push(makeBay(ls + r * Math.cos(t0), r * Math.sin(t0), ls + r * Math.cos(t1), r * Math.sin(t1), "arc", false));
  }
  bays.push(...edgeBays(ls, r, x0, r, Math.max(1, Math.round(straight / module)), "back"));
  bays.push(...edgeBays(x0, r, x0, -r, Math.max(1, Math.round((2 * r) / module)), "end"));
  // one mullion at the start of every bay; its normal bisects the two bays it joins
  const vertices = bays.map((b, i) => {
    const prev = bays[(i - 1 + bays.length) % bays.length];
    const nx = b.nx + prev.nx, nz = b.nz + prev.nz, l = Math.hypot(nx, nz) || 1;
    return { x: b.ax, z: b.az, nx: nx / l, nz: nz / l };
  });
  return { vertices, bays };
}

/** Dense outline of a plan shape, offset outwards by `off` (for slabs and roofs). */
export function outline(p: PlanShape, off = 0, arcSegments = 64): [number, number][] {
  const { x0, ls, r } = p, R = r + off;
  const pts: [number, number][] = [[x0 - off, -R]];
  for (let i = 0; i <= arcSegments; i++) {
    const t = -Math.PI / 2 + (Math.PI * i) / arcSegments;
    pts.push([ls + R * Math.cos(t), R * Math.sin(t)]);
  }
  pts.push([x0 - off, R]);
  return pts;
}

export function buildLayout(inp: Inputs): Layout {
  const r = inp.depth / 2;
  const plan: PlanShape = { x0: 0, ls: Math.max(inp.length - r, 2), r };
  const top: PlanShape = { ...plan, ls: Math.max(plan.ls - SETBACK, 2) };
  const doorModule = inp.doors ? inp.module * 2 : 0;
  const storeys: Storey[] = [];
  const n = inp.storeys + 1;
  for (let i = 0; i < n; i++) {
    const isTop = i === n - 1 && i > 0 && inp.setback;
    const p = isTop ? top : plan;
    storeys.push({
      index: i,
      y0: i === 0 ? 0 : inp.groundHeight + (i - 1) * inp.storeyHeight,
      height: i === 0 ? inp.groundHeight : inp.storeyHeight,
      plan: p,
      ring: ring(p, inp.module, i === 0 ? doorModule : 0),
    });
  }
  const height = inp.groundHeight + inp.storeys * inp.storeyHeight;
  const slabs: Slab[] = storeys.slice(1).map(s => ({ y: s.y0, plan: plan, projection: SLAB_PROJECTION, terrace: s.plan !== plan }));
  slabs.push({ y: height, plan: storeys[n - 1].plan, projection: SLAB_PROJECTION, terrace: false });
  const cwBays = storeys.flatMap(s => s.ring.bays.filter(b => !b.door));
  const doorBays = storeys[0].ring.bays.filter(b => b.door);
  return {
    storeys, slabs, height, plan,
    maxBay: Math.max(...cwBays.map(b => b.width)),
    doorBay: doorBays.length ? Math.max(...doorBays.map(b => b.width)) : 0,
  };
}
