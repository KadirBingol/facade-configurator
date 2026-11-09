// Peak velocity pressure after EN 1991-1-4 (simplified: flat terrain, c_dir = c_season = c_o = 1).
import type { Terrain } from "./types";

export const TERRAINS: Record<Terrain, { label: string; z0: number; zmin: number }> = {
  "0": { label: "Sea / coastal", z0: 0.003, zmin: 1 },
  II: { label: "Open country", z0: 0.05, zmin: 2 },
  III: { label: "Suburban", z0: 0.3, zmin: 5 },
  IV: { label: "City centre", z0: 1.0, zmin: 10 },
};

const RHO = 1.25; // kg/m³ air density

/** peak velocity pressure q_p(z) in Pa at height z (m) for basic wind speed vb (m/s) */
export function peakPressure(vb: number, z: number, terrain: Terrain): number {
  const { z0, zmin } = TERRAINS[terrain];
  const zz = Math.max(z, zmin);
  const kr = 0.19 * Math.pow(z0 / 0.05, 0.07);
  const lnz = Math.log(zz / z0);
  const vm = kr * lnz * vb;          // mean wind speed
  const iv = 1 / lnz;                // turbulence intensity
  return (1 + 7 * iv) * 0.5 * RHO * vm * vm;
}

/** Net pressure coefficient for facade elements: corner suction zone A (c_pe,10 = -1.2) plus
 *  internal pressure +0.2. Applied to the whole facade in this demo (conservative). */
export const CP_NET = 1.4;
