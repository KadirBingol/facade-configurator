"""Bundle the product data the facade demo needs into one JSON (plus the HDRI).

Usage: python build_demo_data.py <repo root> <app public dir>

Mockup data: profile sections come from the extracted Reynaers library, section properties are
calculated from that geometry (checked against Reynaers: 007.0100 Ix 114.76 vs 114.763 cm4,
012.5360 13.86 vs 13.85, 012.5375 543.8 vs 544.25). System rules live in the app (src/core/rules.ts).

Sections are normalised for the viewer: x = across the facade (centred), y = depth with the
outer face at y = 0 and the inside towards +y, in mm.
"""
import json, os, shutil, sys
from pathlib import Path
from shapely import affinity
from shapely.geometry import Polygon
from shapely.ops import unary_union

REY = "assets/02_in-house/001-aluminum-systems_reynaers"
GLASS = "assets/02_in-house/003_architectural-glass_sisecam/sisecam-prosol-t-60-one/glass-library.json"
SKY = "assets/01_outsource/000_environment_polyhaven/kloofendal_48d_partly_cloudy_puresky"
HDRI = SKY + "_2k.hdr"              # lighting + reflections
SKY_JPG = SKY + "_tonemapped.jpg"   # Poly Haven's full-res tonemapped JPG -> sharp 8k background
SKY_BG_WIDTH = 8192
CW86_HALVES = ["007.0100", "007.0101", "007.0102", "107.0100"]
CP130 = {"006.1982": "outer frame", "006.1986": "sliding vent"}
JOINT_GAP = 9.0  # mm between the two half-mullions (38.5 - 9 - 38.5)


def load(system, art):
    return json.loads((Path(REY) / system / "profiles" / art / f"{art}.json").read_text())


def polys(rec, mat):
    return [Polygon(p["outer"], p["holes"]) for p in rec["parts"].get(mat, [])]


def section_props(ps):
    """area and centroidal second moments of a set of polygons (Green's theorem), mm in, cm out"""
    A = Sx = Sy = Ixx = Iyy = 0.0
    for p in ps:
        for ring, sign in [(p.exterior, 1)] + [(h, -1) for h in p.interiors]:
            c = list(ring.coords)[:-1]
            n = len(c)
            a = sx = sy = ixx = iyy = 0.0
            for i in range(n):
                x0, y0 = c[i]
                x1, y1 = c[(i + 1) % n]
                k = x0 * y1 - x1 * y0
                a += k; sx += (x0 + x1) * k; sy += (y0 + y1) * k
                ixx += (y0 * y0 + y0 * y1 + y1 * y1) * k; iyy += (x0 * x0 + x0 * x1 + x1 * x1) * k
            o = 1 if a > 0 else -1  # independent of ring orientation
            A += sign * abs(a) / 2; Sx += sign * o * sx / 6; Sy += sign * o * sy / 6
            Ixx += sign * o * ixx / 12; Iyy += sign * o * iyy / 12
    cx, cy = Sx / A, Sy / A
    Ix, Iy = Ixx - A * cy * cy, Iyy - A * cx * cx
    minx, miny, maxx, maxy = unary_union(ps).bounds
    return {"area_mm2": round(A, 1),
            # Ix: bending about the axis along the facade face (wind), Iy: bending in the facade plane (glass weight)
            "Ix_cm4": round(Ix / 1e4, 2), "Iy_cm4": round(Iy / 1e4, 2),
            "Wx_cm3": round(Ix / max(maxy - cy, cy - miny) / 1e3, 2), "Wy_cm3": round(Iy / max(maxx - cx, cx - minx) / 1e3, 2)}


def rings(geoms, tol=0.15):
    out = []
    for g in geoms:
        g = g.simplify(tol)
        for p in ([g] if g.geom_type == "Polygon" else list(g.geoms)):
            if p.geom_type == "Polygon" and p.area > 1:
                out.append({"outer": [[round(x, 2), round(y, 2)] for x, y in list(p.exterior.coords)[:-1]],
                            "holes": [[[round(x, 2), round(y, 2)] for x, y in list(h.coords)[:-1]]
                                      for h in p.interiors if Polygon(h).area > 1]})
    return out


def normalise(parts, depth_axis="y"):
    """x centred, outer face at y = 0; swaps the axes when the depth is drawn along x"""
    if depth_axis == "x":
        parts = {m: [affinity.affine_transform(g, [0, 1, 1, 0, 0, 0]) for g in gs] for m, gs in parts.items()}
    minx, miny, maxx, maxy = unary_union([g for gs in parts.values() for g in gs]).bounds
    return {m: [affinity.translate(g, -(minx + maxx) / 2, -miny) for g in gs] for m, gs in parts.items()}


def main(root, public):
    os.chdir(root)
    public = Path(public)
    out = {"note": "MOCKUP for the demo. Sections from the extracted Reynaers library; section properties calculated from that geometry.",
           "profiles": {}, "glasses": []}
    for art in CW86_HALVES:
        rec = load("ConceptWall-86", art)
        mats = {m: polys(rec, m) for m in rec["parts"]}
        # orient as in the catalogue (the catalogue block is the mirrored poster drawing), then build the pair:
        # half A left of the joint with its joint side towards the centre, half B its mirror image, 9 mm apart
        if (rec.get("catalogue_fit") or {"mirror_x": True}).get("mirror_x"):
            mats = {m: [affinity.scale(g, -1, 1, origin=(0, 0)) for g in gs] for m, gs in mats.items()}
        maxx = unary_union([g for gs in mats.values() for g in gs]).bounds[2]
        a = {m: [affinity.translate(g, -JOINT_GAP / 2 - maxx, 0) for g in gs] for m, gs in mats.items()}
        pair = normalise({m: gs + [affinity.scale(g, -1, 1, origin=(0, 0)) for g in gs] for m, gs in a.items()})
        half = section_props(polys(rec, "aluminium"))
        out["profiles"][art] = {
            "article": art, "system": "CW 86-EF", "role": "element half-mullion / stack-joint profile (used as a pair)",
            "size_mm": rec["size_mm"], "weight_kg_m": rec["weight_kg_m"],
            "half": half,
            "pair": {k: round(v * 2, 2) for k, v in half.items()},
            "section": {m: rings(gs) for m, gs in pair.items()},
            "outside": "y = 0 face (glass side in catalogue detail CW86-EF_001001)",
        }
    for art, role in CP130.items():
        rec = load("ConceptPatio-130", art)
        axis = "x" if rec["size_mm"][0] > rec["size_mm"][1] else "y"
        mats = normalise({m: polys(rec, m) for m in rec["parts"]}, axis)
        out["profiles"][art] = {"article": art, "system": "CP 130", "role": role,
                                "size_mm": rec["size_mm"], "weight_kg_m": rec["weight_kg_m"],
                                "half": section_props(polys(rec, "aluminium")),
                                "section": {m: rings(gs) for m, gs in mats.items()},
                                "outside": "assumed (visual only)"}
    g = json.loads(Path(GLASS).read_text(encoding="utf-8"))
    keep = ("id", "name", "unit_type", "build_up", "thickness_mm", "panes_mm", "cavities_mm", "laminated", "weight_kg_m2",
            "ug_w_m2k", "light_transmission_pct", "light_reflection_out_pct", "solar_factor_g_pct", "solar_absorption_pct",
            "acoustic_rw", "tempered", "heat_strengthened", "reflection_rgb", "transmission_rgb")
    out["glasses"] = [{k: x.get(k) for k in keep} for x in g["glasses"]]
    out["glass_source"] = f"{g['manufacturer']} {g['product_line']} BIM smart objects (IFC)"
    (public / "data").mkdir(parents=True, exist_ok=True)
    (public / "data" / "catalog.json").write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    (public / "hdri").mkdir(exist_ok=True)
    shutil.copy(HDRI, public / "hdri" / Path(HDRI).name)
    from PIL import Image  # pillow; the source JPG is 16k, too heavy for a browser texture
    Image.MAX_IMAGE_PIXELS = None
    im = Image.open(SKY_JPG).convert("RGB")
    im = im.resize((SKY_BG_WIDTH, SKY_BG_WIDTH // 2), Image.LANCZOS)
    # full chroma (4:4:4): the sky shader finds clouds by colour saturation, 4:2:0 would make them blocky
    im.save(public / "hdri" / (Path(SKY).name + "_bg.jpg"), quality=94, subsampling=0, optimize=True)
    for a, p in out["profiles"].items():
        print(a, p.get("pair", p["half"]))
    print(len(out["glasses"]), "glasses;", round((public / "data" / "catalog.json").stat().st_size / 1024), "KB")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
