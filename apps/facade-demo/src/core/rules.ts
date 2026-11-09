// Rules engine: inputs + catalogue + layout -> narrowed options, checks and a bill of materials.
// MOCKUP: the thresholds marked (mockup) are placeholders until Reynaers / Şişecam give real system
// rules. Section properties are real (calculated from the extracted sections).
import type { Catalog, Check, Glass, GlassFilter, Inputs, Status, VariantId } from "./types";
import type { Layout } from "./layout";
import { CP_NET, peakPressure } from "./wind";

export interface Variant {
  id: VariantId;
  name: string;
  mullion: string;               // half-profile article, used as a pair
  uf: number;                    // W/m²K (mockup)
  glass: [number, number];       // glass thickness range mm
  minTemp: number;               // lowest operating temperature the variant is offered for (mockup)
  source: string;
}

// Variant -> half-mullion, from the CW 86-EF catalogue details (3 JU, 3a NI, 3b ST, 3d HI).
// Glass ranges from the brochure (4–38 mm, HI 30–50 mm). Uf: brochure gives "1.5 depending on combination".
export const VARIANTS: Variant[] = [
  { id: "NI", name: "CW 86-EF · Not insulated", mullion: "007.0100", uf: 5.9, glass: [4, 38], minTemp: 5, source: "detail 3a" },
  { id: "JU", name: "CW 86-EF · Junior", mullion: "007.0101", uf: 3.0, glass: [4, 38], minTemp: -5, source: "detail 3" },
  { id: "ST", name: "CW 86-EF · Standard", mullion: "007.0102", uf: 2.4, glass: [4, 38], minTemp: -15, source: "detail 3b" },
  { id: "HI", name: "CW 86-EF · High insulation", mullion: "107.0100", uf: 1.5, glass: [30, 50], minTemp: -40, source: "detail 3d" },
];

export const DOOR = {
  frame: "006.1982", vent: "006.1986",
  maxVentHeight: 2.7,                         // m, CP 130 brochure
  maxVentWeight: { "CP 130": 300, "CP 130-LS": 400 } as Record<string, number>, // kg, brochure
  glass: [25, 43] as [number, number],        // mm, brochure
};

const E = 70e9;            // Pa, aluminium
const FD = 160e6 / 1.1;    // Pa, design strength 6060/6063-T6 (f0.2 160 MPa, γM 1.1)
const ALPHA = 23e-6;       // 1/K aluminium thermal expansion
const G = 9.81;
const JOINT_CAPACITY = 10; // mm movement the stack joint takes (mockup)
const PSI = 0.08;          // W/mK glass edge, aluminium spacer (mockup)
const FRAME_W = 0.086;     // m visible frame width
const BLOCK_A = 0.1;       // m setting blocks from the bay ends

/** EN 13830 deflection limit for a span L (m), in mm */
export function deflectionLimit(L: number): number {
  const mm = L * 1000;
  return mm <= 3000 ? mm / 200 : mm < 7500 ? 5 + mm / 300 : mm / 250;
}

/** Lowest Ug the climate asks for (mockup): colder sites need better glass */
export function requiredUg(tMin: number): number {
  return tMin >= 0 ? 2.0 : tMin >= -15 ? 1.4 : 1.0;
}

export function tintOf(g: Glass): GlassFilter["tint"] {
  const id = g.id;
  return id.startsWith("deepblue") ? "deepblue" : id.startsWith("extraclear") ? "extraclear" : id.startsWith("ultraclear") ? "ultraclear" : "neutral";
}

export interface GlassOption { glass: Glass; ok: boolean; reasons: string[] }
export interface VariantOption {
  variant: Variant;
  ok: boolean;              // usable with the current inputs
  reasons: string[];        // why not
  deflection: number;       // mm, governing storey
  deflectionLimit: number;
  stress: number;           // MPa
  glassDeflection: number;  // mm, stack profile under glass weight
}

export interface Result {
  wind: { qp: number; w: number; height: number };
  glassOptions: GlassOption[];
  glass: Glass | undefined;
  variants: VariantOption[];
  variant: VariantOption | undefined;
  door: { system: string | null; ventWeight: number; ventWidth: number; ventHeight: number; fanlight: number; ok: boolean; reason?: string } | null;
  checks: Check[];
  ucw: number;
  bom: { item: string; article: string; qty: number; unit: string; kg?: number }[];
  totals: { glassM2: number; glassT: number; aluT: number; facadeM2: number };
}

function glassFilterReasons(g: Glass, f: GlassFilter, tMin: number): string[] {
  const r: string[] = [];
  if (f.unit === "double" && !g.unit_type.startsWith("Double")) r.push("not double glazing");
  if (f.unit === "triple" && !g.unit_type.startsWith("Triple")) r.push("not triple glazing");
  if (f.laminated === "yes" && !g.laminated) r.push("not laminated");
  if (f.laminated === "no" && g.laminated) r.push("laminated");
  if (f.tint !== "all" && tintOf(g) !== f.tint) r.push(`tint ${tintOf(g)}`);
  if (g.light_transmission_pct < f.ltMin) r.push(`light transmission ${g.light_transmission_pct}% < ${f.ltMin}%`);
  const ug = requiredUg(tMin);
  if (g.ug_w_m2k > ug) r.push(`Ug ${g.ug_w_m2k} > ${ug} needed at ${tMin} °C`);
  return r;
}

export function evaluate(inp: Inputs, cat: Catalog, lay: Layout): Result {
  // ---- wind at the top of the building (governs every storey in this demo)
  const qp = peakPressure(inp.windSpeed, lay.height, inp.terrain);
  const w = qp * CP_NET;

  // ---- glass: filters + climate narrow the list
  const glassOptions = cat.glasses.map(g => {
    const reasons = glassFilterReasons(g, inp.glassFilter, inp.tMin);
    const fitsAny = VARIANTS.some(v => g.thickness_mm >= v.glass[0] && g.thickness_mm <= v.glass[1]);
    if (!fitsAny) reasons.push(`${g.thickness_mm} mm fits no CW 86-EF variant`);
    return { glass: g, ok: reasons.length === 0, reasons };
  });
  const glass = cat.glasses.find(g => g.id === inp.glassId) ?? glassOptions.find(o => o.ok)?.glass;

  // ---- curtain wall variants: thermal + glass + structure
  const spans = [inp.groundHeight, inp.storeyHeight];
  const bay = lay.maxBay;
  const variants: VariantOption[] = VARIANTS.map(v => {
    const p = cat.profiles[v.mullion];
    const pair = p.pair ?? p.half;
    const reasons: string[] = [];
    if (inp.tMin < v.minTemp) reasons.push(`offered down to ${v.minTemp} °C (mockup)`);
    if (glass && (glass.thickness_mm < v.glass[0] || glass.thickness_mm > v.glass[1]))
      reasons.push(`takes ${v.glass[0]}–${v.glass[1]} mm glass`);
    // mullion: simply supported over one storey, uniform wind load over the bay width
    let defl = 0, dlim = Infinity, stress = 0;
    for (const L of spans) {
      const q = w * bay;                                         // N/m
      const d = (5 * q * L ** 4) / (384 * E * pair.Ix_cm4 * 1e-8) * 1000;
      const s = (1.5 * q * L * L / 8) / (pair.Wx_cm3 * 1e-6) / 1e6;
      if (d / deflectionLimit(L) > defl / dlim) { defl = d; dlim = deflectionLimit(L); }
      stress = Math.max(stress, s);
    }
    if (defl > dlim) reasons.push(`mullion deflects ${defl.toFixed(1)} mm > ${dlim.toFixed(1)} mm`);
    if (stress > FD / 1e6) reasons.push(`mullion stress ${stress.toFixed(0)} MPa > ${(FD / 1e6).toFixed(0)} MPa`);
    // stack profile (one half) carries the glass weight on two setting blocks
    let gd = 0;
    if (glass) {
      const P = (glass.weight_kg_m2 * bay * (inp.storeyHeight - 0.3) * G) / 2;
      gd = (P * BLOCK_A * (3 * bay * bay - 4 * BLOCK_A * BLOCK_A)) / (24 * E * p.half.Iy_cm4 * 1e-8) * 1000;
      const glim = Math.min((bay * 1000) / 500, 3);
      if (gd > glim) reasons.push(`glass weight bends the stack profile ${gd.toFixed(1)} mm > ${glim.toFixed(1)} mm`);
    }
    return { variant: v, ok: reasons.length === 0, reasons, deflection: defl, deflectionLimit: dlim, stress, glassDeflection: gd };
  });
  // auto: the lightest variant that passes everything; otherwise the user's pick
  const byWeight = [...variants].sort((a, b) => cat.profiles[a.variant.mullion].weight_kg_m - cat.profiles[b.variant.mullion].weight_kg_m);
  const variant = inp.variant === "auto"
    ? byWeight.find(v => v.ok) ?? byWeight.find(v => !v.reasons.some(r => r.startsWith("offered")))
    : variants.find(v => v.variant.id === inp.variant);

  // ---- CP 130 sliding doors on the ground floor
  let door: Result["door"] = null;
  if (inp.doors && lay.doorBay > 0 && glass) {
    const clear = inp.groundHeight - 0.3 - 0.1;
    const ventHeight = Math.min(clear, DOOR.maxVentHeight);
    const fanlight = Math.max(0, clear - ventHeight);
    const ventWidth = lay.doorBay / 2 + 0.05;                  // two vents, XO, with overlap
    const ventWeight = glass.weight_kg_m2 * (ventWidth - 0.12) * (ventHeight - 0.12)
      + cat.profiles[DOOR.vent].weight_kg_m * 2 * (ventWidth + ventHeight);
    let system: string | null = ventWeight <= DOOR.maxVentWeight["CP 130"] ? "CP 130" : ventWeight <= DOOR.maxVentWeight["CP 130-LS"] ? "CP 130-LS" : null;
    let reason: string | undefined = system ? undefined : `vent weighs ${ventWeight.toFixed(0)} kg > 400 kg (CP 130-LS)`;
    if (glass.thickness_mm < DOOR.glass[0] || glass.thickness_mm > DOOR.glass[1]) {
      system = null; reason = `CP 130 takes ${DOOR.glass[0]}–${DOOR.glass[1]} mm glass, this is ${glass.thickness_mm} mm`;
    }
    door = { system, ventWeight, ventWidth, ventHeight, fanlight, ok: !!system, reason };
  }

  // ---- thermal
  const dT = inp.tMax - inp.tMin;
  const movement = ALPHA * inp.storeyHeight * 1000 * dT;
  const uf = variant?.variant.uf ?? 3;
  const H = inp.storeyHeight, B = bay;
  const A = H * B, Af = FRAME_W * H + FRAME_W * (B - FRAME_W), Ag = A - Af, lg = 2 * (B - FRAME_W + H - FRAME_W);
  const ucw = glass ? (Ag * glass.ug_w_m2k + Af * uf + lg * PSI) / A : 0;

  // ---- checks
  const st = (ok: boolean, warn = false): Status => (ok ? (warn ? "warn" : "ok") : "fail");
  const checks: Check[] = [];
  checks.push({ id: "wind", label: "Design wind pressure", status: "ok",
    value: `${(w / 1000).toFixed(2)} kPa`, limit: `q_p ${(qp / 1000).toFixed(2)} kPa × ${CP_NET} at ${lay.height.toFixed(1)} m`,
    note: "EN 1991-1-4, corner suction applied to the whole facade" });
  if (variant) {
    checks.push({ id: "defl", label: `Mullion deflection (2 × ${variant.variant.mullion})`, status: st(variant.deflection <= variant.deflectionLimit),
      value: `${variant.deflection.toFixed(1)} mm`, limit: `≤ ${variant.deflectionLimit.toFixed(1)} mm (EN 13830)` });
    checks.push({ id: "stress", label: "Mullion bending stress", status: st(variant.stress <= FD / 1e6),
      value: `${variant.stress.toFixed(0)} MPa`, limit: `≤ ${(FD / 1e6).toFixed(0)} MPa` });
    checks.push({ id: "glassload", label: "Stack profile under glass weight", status: st(variant.glassDeflection <= Math.min(bay * 2, 3)),
      value: `${variant.glassDeflection.toFixed(1)} mm`, limit: `≤ ${Math.min(bay * 2, 3).toFixed(1)} mm` });
    checks.push({ id: "variant", label: "Variant for the climate", status: st(inp.tMin >= variant.variant.minTemp),
      value: `${variant.variant.id}, Uf ${variant.variant.uf}`, limit: `offered from ${variant.variant.minTemp} °C (mockup)` });
  }
  if (glass) {
    const ug = requiredUg(inp.tMin);
    checks.push({ id: "ug", label: "Glass insulation", status: st(glass.ug_w_m2k <= ug),
      value: `Ug ${glass.ug_w_m2k}`, limit: `≤ ${ug} at ${inp.tMin} °C (mockup)` });
    const hot = glass.solar_absorption_pct > 40 && inp.tMax >= 35;
    checks.push({ id: "thermalstress", label: "Thermal stress in the glass", status: hot && !glass.heat_strengthened ? "fail" : hot ? "warn" : "ok",
      value: `${glass.solar_absorption_pct}% solar absorption`, limit: hot ? "heat-strengthened / tempered needed" : "low risk",
      note: "Şişecam: solar-control units can break thermally; ask for a thermal breakage calculation." });
  }
  checks.push({ id: "movement", label: "Thermal movement per storey", status: st(movement <= JOINT_CAPACITY, movement > JOINT_CAPACITY * 0.7),
    value: `${movement.toFixed(1)} mm (ΔT ${dT} K)`, limit: `≤ ${JOINT_CAPACITY} mm stack joint (mockup)` });
  checks.push({ id: "ucw", label: "Facade U-value (Ucw)", status: "ok", value: `${ucw.toFixed(2)} W/m²K`, limit: "EN ISO 12631, simplified" });
  if (door) {
    checks.push({ id: "door", label: "Ground floor sliding doors", status: st(door.ok),
      value: door.ok ? `${door.system}, vent ${door.ventWeight.toFixed(0)} kg` : "not possible", limit: door.reason ?? `≤ ${DOOR.maxVentWeight[door.system!]} kg, ≤ ${DOOR.maxVentHeight} m high` });
    if (door.fanlight > 0) checks.push({ id: "fanlight", label: "Fixed glass above the doors", status: "warn",
      value: `${door.fanlight.toFixed(2)} m`, limit: `vents max ${DOOR.maxVentHeight} m high` });
  }
  checks.push({ id: "bar", label: "Bar length (stock)", status: st(inp.storeyHeight <= 6.5 && inp.groundHeight <= 6.5),
    value: `${Math.max(inp.storeyHeight, inp.groundHeight).toFixed(2)} m per element`, limit: "≤ 6.5 m bar (mockup)" });

  // ---- bill of materials
  const bom: Result["bom"] = [];
  let mullionM = 0, stackM = 0, glassM2 = 0, facadeM2 = 0, doorCount = 0;
  for (const s of lay.storeys) {
    for (const b of s.ring.bays) {
      facadeM2 += b.width * s.height;
      if (b.door) { doorCount++; continue; }
      glassM2 += Math.max(b.width - FRAME_W, 0) * Math.max(s.height - SLAB_GLASS_LOSS, 0);
      stackM += 2 * b.width;                 // top + bottom half profiles of the element
    }
    mullionM += 2 * s.ring.vertices.length * s.height; // two halves per joint
  }
  if (variant) {
    const p = cat.profiles[variant.variant.mullion];
    bom.push({ item: "Half-mullion (element joints)", article: p.article, qty: mullionM, unit: "m", kg: mullionM * p.weight_kg_m });
    bom.push({ item: "Element top/bottom profile (stack joints)", article: p.article, qty: stackM, unit: "m", kg: stackM * p.weight_kg_m });
  }
  if (glass) bom.push({ item: `Glass · ${glass.unit_type}`, article: glass.id, qty: glassM2, unit: "m²", kg: glassM2 * glass.weight_kg_m2 });
  if (door?.ok) {
    const f = cat.profiles[DOOR.frame], v = cat.profiles[DOOR.vent];
    const fm = doorCount * 2 * (lay.doorBay + door.ventHeight), vm = doorCount * 2 * 2 * (door.ventWidth + door.ventHeight);
    bom.push({ item: `${door.system} outer frame`, article: f.article, qty: fm, unit: "m", kg: fm * f.weight_kg_m });
    bom.push({ item: `${door.system} sliding vent`, article: v.article, qty: vm, unit: "m", kg: vm * v.weight_kg_m });
    bom.push({ item: `${door.system} XO door`, article: "set", qty: doorCount, unit: "pcs" });
  }
  const aluT = bom.filter(b => b.unit === "m").reduce((a, b) => a + (b.kg ?? 0), 0) / 1000;
  return {
    wind: { qp, w, height: lay.height },
    glassOptions, glass, variants, variant, door, checks, ucw, bom,
    totals: { glassM2, glassT: glass ? (glassM2 * glass.weight_kg_m2) / 1000 : 0, aluT, facadeM2 },
  };
}

const SLAB_GLASS_LOSS = 0.4; // m of each storey hidden behind the slab
