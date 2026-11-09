// Time of day -> sun, sky and exposure parameters (no three.js here).
// Ported from the brc-configurator time-of-day panel (monorepo apps/*/public/configurators/brc-configurator/src/core/scene.js):
// hour slider + site rotation, sun elevation from a sine over the day, warm colour near the horizon,
// environment intensity following the elevation. Extended with a night (moon, stars, interior lights on).

export const SUNRISE = 6, SUNSET = 20;            // demo day (mid-latitude, early summer)
const MAX_ELEVATION = (62 * Math.PI) / 180;

export interface Daylight {
  sun: [number, number, number];   // unit vector towards the sun (world)
  sinE: number;                    // sine of the sun elevation (negative below the horizon)
  sunIntensity: number;
  sunColor: [number, number, number];
  env: number;                     // HDR environment intensity (reflections, ambient)
  night: number;                   // 0 day .. 1 full night
  golden: number;                  // 0 .. 1 near the horizon
  moon: number;
  exposure: number;                // renderer tone-mapping exposure (eye adaptation)
  cloud: [number, number, number]; // light on the clouds
  interior: number;                // share of the interior seen through the glass (indoor/outdoor ratio)
  glow: number;                    // interior lights 0 .. 1
}

const sstep = (a: number, b: number, x: number) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
const mix3 = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t) as [number, number, number];

/** hour 0..24; north = site rotation in degrees (where north points, like brc's "sun rotation") */
export function daylight(hour: number, north: number): Daylight {
  const f = (hour - SUNRISE) / (SUNSET - SUNRISE);
  const e = MAX_ELEVATION * Math.sin(Math.PI * f);
  const sinE = Math.sin(e);
  // compass bearing: east (90) at sunrise, south (180) at noon, west (270) at sunset
  const A = ((90 + 180 * f) * Math.PI) / 180, R = (north * Math.PI) / 180;
  // site frame: east = +x, north = -z; then rotate the site by `north` about +y
  const hx0 = Math.sin(A), hz0 = -Math.cos(A);
  const hx = hx0 * Math.cos(R) + hz0 * Math.sin(R), hz = -hx0 * Math.sin(R) + hz0 * Math.cos(R);
  const ce = Math.cos(e);
  const golden = 1 - sstep(0.0, 0.4, sinE);
  const night = 1 - sstep(-0.2, 0.0, sinE);
  const day = sstep(-0.1, 0.12, sinE);
  return {
    sun: [ce * hx, sinE, ce * hz],
    sinE,
    sunIntensity: 3.2 * sstep(0.0, 0.08, sinE) * (0.55 + 0.45 * sstep(0.1, 0.6, sinE)),
    sunColor: mix3([1, 0.95, 0.88], [1, 0.58, 0.32], golden ** 1.5),
    env: 0.015 + 0.985 * sstep(-0.15, 0.35, sinE),
    night, golden,
    moon: 0.3 * night,
    exposure: 1 + 0.9 * night,
    cloud: mix3([0.018, 0.022, 0.035], mix3([0.95, 0.95, 0.97], [1.0, 0.62, 0.42], golden ** 1.3), day),
    interior: 0.4 + 0.8 * night,
    glow: sstep(0.1, 0.9, night + 0.35 * golden),
  };
}

export function formatHour(h: number) {
  const hh = Math.floor(h) % 24, mm = Math.round((h % 1) * 60) % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}
