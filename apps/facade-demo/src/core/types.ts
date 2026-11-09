// Data model shared by the rules engine, the viewer and the UI. No three.js in here.

export type Pt = [number, number];
export interface SectionRing { outer: Pt[]; holes: Pt[][] }

export interface SectionProps { area_mm2: number; Ix_cm4: number; Iy_cm4: number; Wx_cm3: number; Wy_cm3: number }

export interface ProfileData {
  article: string;
  system: string;
  role: string;
  size_mm: [number, number];
  weight_kg_m: number;
  half: SectionProps;          // one profile
  pair?: SectionProps;         // CW 86-EF half-mullions work as a pair at the element joint
  section: Record<string, SectionRing[]>; // material -> rings; x across the facade, y = depth (0 = outer face)
}

export interface Glass {
  id: string;
  name: string;
  unit_type: string;
  build_up: string;
  thickness_mm: number;
  panes_mm: number[];
  cavities_mm: number[];
  laminated: boolean;
  weight_kg_m2: number;
  ug_w_m2k: number;
  light_transmission_pct: number;
  light_reflection_out_pct: number;
  solar_factor_g_pct: number;
  solar_absorption_pct: number;
  acoustic_rw: string;
  tempered: boolean;
  heat_strengthened: boolean;
  reflection_rgb: [number, number, number] | null;
  transmission_rgb: [number, number, number] | null;
}

export interface Catalog {
  note: string;
  glass_source: string;
  profiles: Record<string, ProfileData>;
  glasses: Glass[];
}

export type Terrain = "0" | "II" | "III" | "IV";
export type Look = "CG" | "SG";
export type VariantId = "NI" | "JU" | "ST" | "HI";

export interface GlassFilter {
  unit: "all" | "double" | "triple";
  laminated: "any" | "yes" | "no";
  tint: "all" | "neutral" | "extraclear" | "ultraclear" | "deepblue";
  ltMin: number;               // minimum light transmission %
}

export interface Inputs {
  // building
  storeys: number;             // above the ground floor
  storeyHeight: number;        // m, floor to floor
  groundHeight: number;        // m
  length: number;              // m, overall plan length including the arc end
  depth: number;               // m, plan depth = arc diameter
  module: number;              // m, mullion spacing (target)
  setback: boolean;            // top floor set back from the arc end, with a terrace
  doors: boolean;              // CP 130 sliding doors on the ground floor front
  // climate
  windSpeed: number;           // m/s, basic wind speed vb
  terrain: Terrain;
  tMin: number;                // °C operating range
  tMax: number;
  // products
  variant: VariantId | "auto";
  look: Look;
  glassId: string;
  glassFilter: GlassFilter;
  coating: string;             // hex colour (Jotun / RAL placeholder)
}

export type Status = "ok" | "warn" | "fail";

export interface Check {
  id: string;
  label: string;
  status: Status;
  value: string;               // what we calculated
  limit: string;               // what it is compared with
  note?: string;
}
