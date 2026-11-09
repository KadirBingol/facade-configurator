"""Build the per-product Reynaers library from a profile poster + architect catalogue DXFs.

Usage:
  python build_library.py <out_dir> <poster.dxf> <catalogue.dxf> [<catalogue.dxf> ...]
  (convert the DWGs to DXF first with ODA File Converter, see ../README.md)

Output (<out_dir> = .../02_in-house/001-aluminum-systems_reynaers/<System>):
  index.json                              product list used by tools/profile-viewer
  <category>/<article>/<article>.dwg      the product's own drawing (block copied 1:1, units mm)
  <category>/<article>/<article>.json     section geometry per material (see README)
  <category>/<article>/<article>.svg      section preview
  Variants of one article (e.g. 080.9114 V1/V2/V5, 006.1914 BV1) sit in the same folder
  as <article>_<variant>.*

Sources:
  * profiles: the profile poster is the primary source (it has the RI-PAINT coating line).
    Catalogue drawings of the same article with a suffix (B, BV1 ...) become extra variants.
    Profiles only found in the catalogues get an assumed coating (whole outer contour).
  * gaskets / accessories: only exist in the architect catalogues (layers RI-GASKET / RI-ACCESS).
"""
import json, os, re, shutil, subprocess, sys, tempfile
from pathlib import Path
import ezdxf
from ezdxf import xref
from shapely import affinity
from shapely.geometry import MultiLineString, Polygon
from shapely.ops import unary_union

sys.path.insert(0, str(Path(__file__).parent))
from extract_profiles import (ALU_FALLBACK_HATCH, DENSITY, MAT_LAYERS, OUTLINE_LAYERS,  # noqa: E402
                              extract_block, layer, poly_json)

ODA = r"C:\Program Files\ODA\ODAFileConverter 27.1.0\ODAFileConverter.exe"
SKIP = re.compile(r"^(\*|info|icon|AVE_|\$TD|reference point|GLAS|monorail|2-rail|3-rail|A\$C|\d$)", re.I)
RANK = {"outline+hatch": 0, "hatch": 1, "outline-evenodd": 2, "outline": 3, None: 9}  # best geometry source first
GASKET_PREFIX = ("080", "180", "029")
RULES = {  # category -> (hatch layer -> material, outline layers, fallback material)
    "profiles": (MAT_LAYERS, OUTLINE_LAYERS, "aluminium"),
    "gaskets": ({"RI-HATCH-I": "epdm", "RI-GASKET": "epdm", "GASKET": "epdm"}, {"RI-GASKET", "GASKET", "0"}, "epdm"),
    "accessories": ({}, {"RI-ACCESS"}, "accessory"),
}


def split_name(name):
    """block name -> (article base, variant suffix), or None for blocks that are not articles (glass, screws ...).
    0809114V1 -> (0809114, V1); RYN-0809114 -> (0809114, RYN); 070100b -> (0070100, B)  (leading zero dropped);
    0070161b_10253691_657 -> (0070161, B)  (Inventor id stripped); 056.6361.00 -> (0566361, '')."""
    n = re.sub(r"_\d+_\d+$", "", name.upper())
    if n.startswith("RYN-"):
        return n[4:11], "RYN"
    m = re.fullmatch(r"(\d{3})\.(\d{4})\.\d{2}", n)
    if m:
        return m[1] + m[2], ""
    if re.fullmatch(r"\d{6}[A-Z]\w*", n):
        n = "0" + n
    if re.fullmatch(r"\d{7}A?", n):  # poster "a" suffix = the plain article
        return n[:7], ""
    if re.fullmatch(r"\d{7}\w+", n):
        return n[:7], n[7:]
    if re.fullmatch(r"[A-Z0-9]{6,7}", n) and sum(c.isdigit() for c in n) >= 5:  # unlisted codes like 0E61960, E70101
        return n, ""
    return None


def display(base):
    return f"{base[:3]}.{base[3:]}" if re.fullmatch(r"\d{7}", base) else base


def category_of(doc, name, base):
    lays = {layer(e) for e in doc.blocks[name]}
    if "RI-ACCESS" in lays or (base[:3].isdigit() and 50 <= int(base[:3]) <= 79):  # 05x-07x = hardware families
        return "accessories"
    if lays & {"RI-GASKET", "GASKET"} or base.startswith(GASKET_PREFIX):
        return "gaskets"
    return "profiles"


def fit_to_catalogue(poster_alu, cat_doc, cat_name):
    """Rigid transform (mirror x, rotate, translate) mapping poster section coords onto the catalogue block."""
    from ezdxf import path as ezpath
    from ezdxf.disassemble import recursive_decompose
    import shapely
    gs = []
    for e in recursive_decompose(cat_doc.blocks[cat_name]):
        if e.dxftype() == "HATCH" and layer(e) in ("RI-HATCH-P", *ALU_FALLBACK_HATCH):
            g = None
            for p in ezpath.from_hatch(e):
                pts = [(v.x, v.y) for v in p.flattening(0.05)]
                if len(pts) >= 3:
                    q = Polygon(pts).buffer(0)
                    g = q if g is None else g.symmetric_difference(q)
            if g is not None:
                gs.append(shapely.make_valid(g))
    if not gs or poster_alu is None:
        return None
    c = shapely.make_valid(unary_union(gs))
    best = None
    for mir in (1, -1):
        for rot in (0, 90, 180, 270):
            q = affinity.rotate(affinity.scale(poster_alu, mir, 1, origin=(0, 0)), rot, origin=(0, 0))
            dx, dy = c.centroid.x - q.centroid.x, c.centroid.y - q.centroid.y
            try:
                err = affinity.translate(q, dx, dy).symmetric_difference(c).area / c.area
            except Exception:
                continue
            if best is None or err < best["error"]:
                best = {"mirror_x": mir == -1, "rotate_deg": rot, "translate_mm": [round(dx, 3), round(dy, 3)], "error": round(err, 4)}
    if best and best["error"] < 0.05:
        best.update(block=cat_name, note="p_catalogue = translate(rotate(mirror(p_poster)))")
        return best
    return None


def svg_preview(parts, path):
    col = {"aluminium": "#a9b1b7", "polyamide": "#1c1c1e", "insulation": "#d8c48a", "epdm": "#26282b", "accessory": "#c98a1b"}
    rings = [(m, pg) for m, pgs in parts.items() for pg in pgs]
    xs = [p[0] for _, pg in rings for p in pg["outer"]]; ys = [p[1] for _, pg in rings for p in pg["outer"]]
    if not xs:
        return
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys); pad = max(x1 - x0, y1 - y0) * 0.04 + 0.5
    f = lambda p: f"{p[0] - x0 + pad:.2f},{y1 - p[1] + pad:.2f}"
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {x1 - x0 + 2 * pad:.2f} {y1 - y0 + 2 * pad:.2f}">']
    for m, pg in rings:
        d = " ".join("M" + " L".join(f(p) for p in r) + " Z" for r in [pg["outer"], *pg["holes"]])
        out.append(f'<path fill="{col.get(m, "#888")}" fill-rule="evenodd" stroke="#333" stroke-width="0.1" d="{d}"/>')
    out.append("</svg>")
    path.write_text("\n".join(out), encoding="utf-8")


def to_dwg(dxf_dir, dwg_dir):
    subprocess.run([ODA, str(dxf_dir), str(dwg_dir), "ACAD2018", "DWG", "0", "1", "*.dxf"], check=True)


def main(out_dir, poster_path, cat_paths):
    out = Path(out_dir)
    if (out / "index.json").exists():
        shutil.rmtree(out)  # rebuilt from scratch, so renamed/removed products don't linger (only an earlier build is wiped)
    poster = ezdxf.readfile(poster_path)
    cats = [(p, ezdxf.readfile(p)) for p in cat_paths]

    # ---- collect variants: (category, base, suffix) -> (doc, block, source file)
    variants, cat_ref = {}, {}
    for b in poster.blocks:
        if re.fullmatch(r"\d{7}[aA]", b.name):
            variants[("profiles", b.name[:7], "")] = [(poster, b.name, Path(poster_path).name)]
    poster_bases = {k[1] for k in variants}
    on_sheet = {e.dxf.name for e in poster.modelspace().query("INSERT")}  # a few blocks are defined but never placed
    for path, doc in cats:
        for name in sorted({e.dxf.name for e in doc.modelspace().query("INSERT")}):
            sp = None if SKIP.match(name) else split_name(name)
            if sp is None:
                continue
            base, suf = sp
            if base in poster_bases and not suf:
                cat_ref.setdefault(base, (doc, name))  # same drawing as the poster: keep for the placement fit
                continue
            key = next((k for k in variants if k[1:] == (base, suf)), None)
            if key and variants[key][0][0] is poster:
                continue
            cat = key[0] if key else ("profiles" if base in poster_bases else category_of(doc, name, base))
            # the same drawing often appears in several files or under several spellings (v1/V1, Inventor ids):
            # keep every candidate, the best-extracting one is chosen below
            variants.setdefault((cat, base, suf), []).append((doc, name, Path(path).name))

    # one category per article: a variant drawn on a generic layer (e.g. a screw on layer "0") follows the
    # category its other drawings were detected with
    by_base = {}
    for cat, base, _ in variants:
        by_base.setdefault(base, set()).add(cat)
    for (cat, base, suf) in list(variants):
        cs = by_base[base] - {"profiles"}
        if cat == "profiles" and base not in poster_bases and len(cs) == 1:
            variants.setdefault((cs.pop(), base, suf), []).extend(variants.pop((cat, base, suf)))

    tmp = Path(tempfile.mkdtemp(prefix="reynaers_lib_"))
    (tmp / "dxf").mkdir(); (tmp / "dwg").mkdir()
    index = {}
    for (cat, base, suf), cands in sorted(variants.items()):
        mat_layers, outline_layers, fallback = RULES[cat]
        best, seen_blocks = None, set()
        for doc, name, src in cands:
            if (id(doc), name) in seen_blocks or name.upper() in seen_blocks:
                continue  # identical block name in another detail file: same drawing
            seen_blocks |= {(id(doc), name), name.upper()}
            r = extract_block(doc, name, mat_layers, outline_layers, fallback)
            if best is None or RANK[r[3] if r[0] else None] < RANK[best[1][3] if best[1][0] else None]:
                best = ((doc, name, src), r)
        (doc, name, src), (parts, paint, label, kind, miss) = best
        stem = display(base) + (f"_{suf}" if suf else "")
        folder = out / cat / display(base)
        folder.mkdir(parents=True, exist_ok=True)
        rec = {"article": display(base), "id": stem, "variant": suf or None, "category": cat, "block": name,
               "source_file": src, "label": label, "geometry": None,
               "placed_on_sheet": name in on_sheet if doc is poster else True}
        if parts:
            u = unary_union(list(parts.values()))
            minx, miny, maxx, maxy = u.bounds
            areas = {m: round(g.area, 2) for m, g in parts.items()}
            paint_geom = MultiLineString(paint) if paint else None
            coat_src = "RI-PAINT" if paint else ("assumed-outer" if "aluminium" in parts else "none")
            rec.update({
                "bbox": [round(minx, 2), round(miny, 2), round(maxx, 2), round(maxy, 2)],
                "size_mm": [round(maxx - minx, 2), round(maxy - miny, 2)],
                "area_mm2": areas,
                "weight_kg_m": round(sum(a * DENSITY[m] for m, a in areas.items() if m in DENSITY), 3) if any(m in DENSITY for m in areas) else None,
                "source": kind, "hatch_miss": miss, "coat_source": coat_src,
                "parts": {m: poly_json(g, paint_geom if m == "aluminium" else None,
                                       assume_outer=(m == "aluminium" and coat_src == "assumed-outer")) for m, g in parts.items()},
                "paint": paint,
            })
            if cat == "profiles" and not suf and base in cat_ref and "aluminium" in parts:
                rec["catalogue_fit"] = fit_to_catalogue(parts["aluminium"], *cat_ref[base])
            rec["geometry"] = f"{cat}/{display(base)}/{stem}.json"
            svg_preview(rec["parts"], folder / f"{stem}.svg")
        (folder / f"{stem}.json").write_text(json.dumps(rec, separators=(",", ":")), encoding="utf-8")

        # the product's own drawing: block content copied into modelspace at the block origin
        nd = xref.write_block(list(doc.blocks[name]), origin=(0, 0, 0))
        nd.header["$INSUNITS"] = 4
        nd.saveas(tmp / "dxf" / f"{stem}.dxf")

        p = index.setdefault((cat, base), {"article": display(base), "category": cat, "folder": f"{cat}/{display(base)}", "variants": []})
        p["variants"].append({k: rec.get(k) for k in ("id", "variant", "block", "source_file", "placed_on_sheet", "geometry", "size_mm", "weight_kg_m", "source", "coat_source")}
                             | {"dwg": f"{cat}/{display(base)}/{stem}.dwg"})
        print(f"{cat:11s} {stem:18s} {kind or 'NO GEOMETRY':14s} {src}")

    to_dwg(tmp / "dxf", tmp / "dwg")
    missing = []
    for (cat, base), p in index.items():
        for v in p["variants"]:
            dwg = tmp / "dwg" / (Path(v["dwg"]).stem + ".dwg")
            if dwg.exists():
                shutil.move(str(dwg), out / v["dwg"])
            else:
                missing.append(v["id"])
    shutil.rmtree(tmp, ignore_errors=True)

    products = sorted(index.values(), key=lambda p: (["profiles", "gaskets", "accessories"].index(p["category"]), p["article"]))
    (out / "index.json").write_text(json.dumps({
        "system": out.name, "units": "mm",
        "sources": [Path(poster_path).name] + [Path(p).name for p in cat_paths],
        "products": products}, indent=1), encoding="utf-8")
    # systems.json next to the system folders: lets the viewer switch between systems
    systems = [{"system": d.name, "index": f"{d.name}/index.json"} for d in sorted(out.parent.iterdir()) if (d / "index.json").exists()]
    (out.parent / "systems.json").write_text(json.dumps({"systems": systems}, indent=1), encoding="utf-8")
    n = {c: sum(1 for p in products if p["category"] == c) for c in RULES}
    print(f"\nproducts {n}, variants {sum(len(p['variants']) for p in products)}, dwg missing {missing}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3:])
