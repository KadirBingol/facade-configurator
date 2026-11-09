"""Şişecam BIM smart-object IFCs -> glass library JSON.

Usage: python extract_sisecam.py <sisecam product folder> <out.json>

Each IFC carries one or more glass build-ups as property sets (IFCPROPERTYSET of
IFCPROPERTYSINGLEVALUE). The CWP (curtain wall panel) files are read; GNM duplicates are skipped.
Weight is calculated from the pane thicknesses (glass 2.5 kg/m² per mm, PVB 1.07 kg/m² per mm);
Şişecam's own "Glass_Unit_Weight" field has no stated unit, so it is kept raw only.
"""
import json, re, sys
from pathlib import Path

ENT = re.compile(r"^#(\d+)=\s*([A-Z0-9]+)\((.*)\);\s*$")
VAL = re.compile(r"^'((?:[^']|'')*)',\$,(?:([A-Z]+)\((.*)\)|\$)")


def decode(s):
    s = s.replace("''", "'")
    return re.sub(r"\\X2\\([0-9A-F]+)\\X0\\", lambda m: "".join(chr(int(m[1][k:k + 4], 16)) for k in range(0, len(m[1]), 4)), s)


def value(kind, raw):
    if raw is None:
        return None
    if kind in ("IFCREAL", "IFCLENGTHMEASURE", "IFCPLANEANGLEMEASURE", "IFCINTEGER"):
        return float(raw.rstrip("."))
    if kind == "IFCBOOLEAN":
        return raw == ".T."
    return decode(raw.strip("'"))


def read(path):
    ents = {}
    for line in open(path, encoding="latin-1"):
        m = ENT.match(line.strip())
        if m:
            ents[int(m[1])] = (m[2], m[3])
    props = {}
    for i, (t, a) in ents.items():
        if t == "IFCPROPERTYSINGLEVALUE":
            m = VAL.match(a)
            if m:
                props[i] = (decode(m[1]), value(m[2], m[3]))
    sets = []
    for i, (t, a) in ents.items():
        if t == "IFCPROPERTYSET":
            refs = [int(x) for x in re.findall(r"#(\d+)", a.split("(", 1)[1])] if "(" in a else []
            d = dict(props[r] for r in refs if r in props)
            if "IGU_Combination_Description" in d or "Overall_Panel_Thickness" in d:
                sets.append(d)
    # property sets of one type are split over several psets: merge those sharing the same description
    merged = {}
    for d in sets:
        key = d.get("IGU_Combination_Description") or d.get("Type")
        merged.setdefault(key, {}).update(d)
    return [d for d in merged.values() if "IGU_Combination_Description" in d]


def rgb(s):
    m = re.findall(r"\d+", s or "")
    return [int(x) for x in m[:3]] if len(m) >= 3 else None


def num(v):
    """numbers are sometimes stored as text ("33."): coerce, keep other text as is"""
    if isinstance(v, str):
        try:
            return float(v.strip().rstrip("."))
        except ValueError:
            return v
    return v


def glass_record(d, src):
    d = {k: num(v) for k, v in d.items()}
    g = lambda k, default=0.0: d.get(k) if d.get(k) is not None else default
    panes = [g(k) for k in ("EXT_GL1_Thickness", "EXT_GL2_Thickness", "MID_GL_Thickness", "INT_GL1_Thickness", "INT_GL2_Thickness")]
    interlayer = g("Overall_Interlayer_Thickness") or g("Interlayer1_Thickness") + g("Interlayer2_Thickness")
    kg_m2 = round(2.5 * sum(panes) + 1.07 * interlayer, 2)
    unit = d.get("Unit_Type", "")
    return {
        "id": re.sub(r"[^A-Za-z0-9]+", "-", d.get("Type", src).split(":")[-1]).strip("-").lower() or src,
        "name": d.get("Exterior_Glass_Pane_Material", "").replace("Sisecam_", "").replace("_", " "),
        "unit_type": unit,
        "build_up": str(d["IGU_Combination_Description"]),
        "thickness_mm": g("Overall_Panel_Thickness"),
        "panes_mm": [p for p in panes if p],
        "cavities_mm": [c for c in (g("Cavity1_Thickness"), g("Cavity2_Thickness")) if c],
        "cavity_gas": d.get("Cavity1_Material"),
        "interlayer_mm": interlayer,
        "weight_kg_m2": kg_m2,
        "weight_raw_glass_unit_weight": d.get("Glass_Unit_Weight"),
        "ug_w_m2k": d.get("Thermal_Conductivity_U-Value_Winter_(W/m²K)") or d.get("Thermal_Conductivity_U-Value_Argon_16mm_(W/m²K)"),
        "light_transmission_pct": d.get("Daylight_Transmittance_(%)"),
        "light_reflection_out_pct": d.get("Daylight_Reflectance_Outdoor_(%)"),
        "solar_factor_g_pct": d.get("Solar_Heat_Gain_Coefficient_(SolarFactor/g)_(%)"),
        "solar_absorption_pct": d.get("Solar_Energy_Absorption_(%)"),
        "acoustic_rw": d.get("Sound_Insulation_Value_Rw(C;Ctr)_(Db)"),
        "laminated": interlayer > 0,
        "tempered": d.get("Is_Tempered"), "heat_strengthened": d.get("Is_Heat_Strengthened"),
        "reflection_rgb": rgb(d.get("IGU_Reflectance_Outside_RGB")),
        "transmission_rgb": rgb(d.get("IGU_Transmission_RGB")),
        "source_file": src,
    }


def main(folder, out):
    recs = {}
    for f in sorted(Path(folder).rglob("*.ifc")):
        if "_GNM_" in f.name:
            continue
        for d in read(f):
            r = glass_record(d, f.name)
            recs.setdefault(r["build_up"], r)
    glasses = sorted(recs.values(), key=lambda r: (r["thickness_mm"], r["id"]))
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    Path(out).write_text(json.dumps({"manufacturer": "Şişecam", "product_line": Path(folder).name, "glasses": glasses}, indent=1, ensure_ascii=False), encoding="utf-8")
    for r in glasses:
        print(f"{r['unit_type'][:6]:6s} {r['thickness_mm']:5.1f}mm {r['weight_kg_m2']:5.1f}kg/m2 Ug={r['ug_w_m2k']} LT={r['light_transmission_pct']} {r['id'][:70]}")
    print(len(glasses), "glass types")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
