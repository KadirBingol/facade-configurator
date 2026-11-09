"""Extract Reynaers profile cross-sections from a profile-poster DXF.

Usage: python extract_profiles.py <poster.dxf> <out.json>
(Convert DWG -> DXF first with ODA File Converter, see README.md.)

Each profile is a block named by article number + "a" (e.g. "0303369a").
Reynaers poster layer conventions:
  RI-HATCH-P   aluminium section (filled)  -> material "aluminium"
  RI-HATCH-PI  polyamide thermal break     -> material "polyamide"
  RI-HATCH-I   insulation insert           -> material "insulation"
  RI-PROFILE   section outline (exact edges)
  RI-PAINT     painted/visible-face offset line -> coating zone
Blocks exported from Inventor use "Hatch (ISO)"/"Primary"/"0" hatches and
"Primary"/"Visible (ISO)" outlines instead.

Geometry strategy: hatches contain text-island holes (AutoCAD cuts them around
dimension text), so they are not used as-is. The outline is split into planar
faces and every face is assigned to the material whose hatch covers >50% of it.
If the outline faces don't reproduce the hatched area (incomplete outline), the
raw hatch is kept.
"""
import json, re, sys
import ezdxf
import shapely
from ezdxf import path as ezpath
from ezdxf.disassemble import recursive_decompose
from shapely.geometry import Polygon, LineString, MultiLineString, Point
from shapely.ops import polygonize, unary_union

FLAT = 0.02  # mm chord tolerance for arcs/splines
SNAP = 0.01  # mm grid used to close tiny drafting gaps in outlines
PAINT_TOL = 1.3  # mm, see coat_flags()
MAT_LAYERS = {"RI-HATCH-P": "aluminium", "RI-HATCH-PI": "polyamide", "RI-HATCH-I": "insulation"}
ALU_FALLBACK_HATCH = {"Hatch (ISO)", "Primary", "0"}
OUTLINE_LAYERS = {"RI-PROFILE", "Primary", "Visible (ISO)"}
DENSITY = {"aluminium": 2.70e-3, "polyamide": 1.30e-3, "insulation": 0.10e-3, "epdm": 1.20e-3}  # g/mm3 == kg/m per mm2
SKIP_OUTLINE = ("RI-DIMENSION", "RI-TEXT", "RI-REFERENCE", "RI-LAYOUT", "Defpoints")
ARTICLE_BLOCK = re.compile(r"\d{7}[aA]")


def layer(e):
    return e.dxf.layer.split("$")[-1]  # strip xref-bind prefixes like "0050276a$0$"


def rings_to_poly(rings):
    """Even-odd fill of closed rings -> (Multi)Polygon."""
    geom = None
    for r in rings:
        if len(r) < 3:
            continue
        p = Polygon(r).buffer(0)
        if p.is_empty:
            continue
        geom = p if geom is None else geom.symmetric_difference(p)
    return geom


def hatch_geom(h):
    return rings_to_poly([[(v.x, v.y) for v in p.flattening(FLAT)] for p in ezpath.from_hatch(h)])


def outline_faces(ents):
    lines = []
    for e in ents:
        try:
            pts = [(round(v.x / SNAP) * SNAP, round(v.y / SNAP) * SNAP) for v in ezpath.make_path(e).flattening(FLAT)]
        except Exception:
            continue
        if len(pts) >= 2 and LineString(pts).length > 0:
            lines.append(LineString(pts))
    if not lines:
        return []
    return [f for f in polygonize(unary_union(lines)) if f.area > 0.01]


def classify_faces(faces, hatches):
    out, rest = {}, []
    for f in faces:
        best, cov = None, 0.0
        for m, g in hatches.items():
            c = f.intersection(g).area / f.area
            if c > cov:
                best, cov = m, c
        if best and cov > 0.5:
            out.setdefault(best, []).append(f)
        else:
            rest.append(f)
    # Faces the hatch skipped (text islands) that cut across a wall: they touch the
    # outer silhouette AND aluminium. Real chambers never touch the outer silhouette.
    if "aluminium" in out and rest:
        alu = unary_union(out["aluminium"])
        skin = unary_union(faces).exterior if unary_union(faces).geom_type == "Polygon" else unary_union(faces).boundary
        for f in rest:
            if f.boundary.intersection(skin).length > 1e-3 and f.boundary.intersection(alu.boundary).length > 1e-3 \
                    and f.area < 0.05 * alu.area:
                out["aluminium"].append(f)
    return {m: unary_union(fs) for m, fs in out.items()}


def coat_flags(ring, paint_geom):
    """1 per ring segment (pts[i] -> pts[i+1]) if it is a painted (visible) face.
    Reynaers draws RI-PAINT exactly 1.0 mm off the painted surface; the back of a
    wall is >= 1 mm + wall thickness away, so a 1.3 mm threshold separates them."""
    if paint_geom is None:
        return [0] * len(ring)
    n = len(ring)
    return [1 if paint_geom.distance(Point((ring[i][0] + ring[(i + 1) % n][0]) / 2,
                                           (ring[i][1] + ring[(i + 1) % n][1]) / 2)) < PAINT_TOL else 0
            for i in range(n)]


def poly_json(g, paint_geom=None, assume_outer=False):
    # snap to a 0.001 mm grid while keeping topology valid (plain rounding can self-intersect)
    g = shapely.set_precision(g.simplify(0.005), 0.001)
    polys = [g] if g.geom_type == "Polygon" else list(getattr(g, "geoms", []))
    r = lambda c: [round(c[0], 3), round(c[1], 3)]
    out = []
    for p in polys:
        if p.geom_type != "Polygon" or p.area < 0.5:
            continue
        outer = [r(c) for c in p.exterior.coords[:-1]]
        holes = [[r(c) for c in i.coords[:-1]] for i in p.interiors if Polygon(i).area > 0.01]
        out.append({"outer": outer, "holes": holes,
                    "coat": [[1] * len(outer) if assume_outer else coat_flags(outer, paint_geom)]
                            + [coat_flags(h, paint_geom) for h in holes]})
    return out


def extract_block(doc, name, mat_layers=MAT_LAYERS, outline_layers=OUTLINE_LAYERS, fallback_mat="aluminium"):
    """mat_layers: hatch layer -> material; outline_layers: layers whose curves bound the faces;
    fallback_mat: material for solid hatches on generic layers and for outline-only blocks."""
    ents = list(recursive_decompose(doc.blocks[name]))
    hatched, fallback, paint, label = {}, {}, [], None
    for e in ents:
        lay, t = layer(e), e.dxftype()
        if t == "HATCH" and (lay in mat_layers or (lay in ALU_FALLBACK_HATCH and e.dxf.pattern_name == "SOLID")):
            g = hatch_geom(e)
            if g is None or g.is_empty:
                continue
            tgt, m = (hatched, mat_layers[lay]) if lay in mat_layers else (fallback, fallback_mat)
            tgt[m] = g if m not in tgt else tgt[m].union(g)
        elif lay == "RI-PAINT" and t in ("LWPOLYLINE", "POLYLINE", "LINE", "ARC"):
            pts = [(round(v.x, 3), round(v.y, 3)) for v in ezpath.make_path(e).flattening(FLAT)]
            if len(pts) >= 2:
                paint.append(pts)
        elif t in ("TEXT", "ATTRIB") and lay == "RI-TEXT-TECHN" and label is None:
            label = e.dxf.text.strip()
    if fallback_mat not in hatched and fallback_mat in fallback:
        hatched[fallback_mat] = fallback[fallback_mat]
    hatched = {m: g.buffer(0) for m, g in hatched.items()}

    faces = outline_faces([e for e in ents if layer(e) in outline_layers and e.dxftype() != "HATCH"])
    if not faces:  # drawings that keep their outline on "0" or another generic layer
        faces = outline_faces([e for e in ents if e.dxftype() not in ("HATCH", "TEXT", "MTEXT", "DIMENSION", "INSERT", "ATTRIB")
                               and not layer(e).startswith(SKIP_OUTLINE) and layer(e) != "RI-PAINT"])
    parts, src, miss = dict(hatched), "hatch", None
    if hatched and faces:
        cls = classify_faces(faces, hatched)
        hat_area = sum(g.area for g in hatched.values())
        miss = round(1 - sum(cls[m].intersection(hatched[m]).area for m in cls) / hat_area, 4)
        if miss < 0.03:
            src = "outline+hatch"
            parts.update(cls)
    elif faces:
        src = "outline"  # no hatch at all: every closed face gets the fallback material (flag for review)
        parts = {fallback_mat: unary_union(faces)}
    # Drawings whose main material is not hatched (catalogue "B" blocks, outline-only parts): the outline is a set
    # of closed rings, so an even-odd fill gives walls with hollow chambers; hatched materials are cut out of it.
    if fallback_mat not in parts or src == "outline":
        eo = rings_to_poly(closed_rings([e for e in ents if (layer(e) in outline_layers or layer(e) == "0") and e.dxftype() != "HATCH"]))
        if eo is not None and not eo.is_empty:
            others = [g for m, g in parts.items() if m != fallback_mat]
            if others and unary_union(others).area > 0.5 * eo.area:
                eo = None  # the hatches already cover most of the outline: e.g. an all-polyamide profile, keep as is
            elif others:
                oth = unary_union(others)
                skin = unary_union([eo, oth]).boundary
                eo = eo.difference(oth)
                # pieces that never reach the outer silhouette are chambers inside the hatched parts, not material
                keep = [g for g in getattr(eo, "geoms", [eo]) if g.boundary.intersection(skin).length > 0.5]
                eo = unary_union(keep) if keep else Polygon()
            if eo is not None and eo.area > 0.5:
                parts[fallback_mat] = eo.buffer(0)
                src = "outline-evenodd"
    return parts, paint, label, src, miss


def closed_rings(ents):
    rings = []
    for e in ents:
        try:
            pts = [(v.x, v.y) for v in ezpath.make_path(e).flattening(FLAT)]
        except Exception:
            continue
        if len(pts) >= 4 and abs(pts[0][0] - pts[-1][0]) < SNAP and abs(pts[0][1] - pts[-1][1]) < SNAP:
            rings.append(pts)
    return rings


def main(src, dst):
    doc = ezdxf.readfile(src)
    names = sorted({e.dxf.name for e in doc.modelspace().query("INSERT") if ARTICLE_BLOCK.fullmatch(e.dxf.name)})
    result = []
    for name in names:
        parts, paint, label, kind, miss = extract_block(doc, name)
        if not parts:
            print(name, "NO GEOMETRY", sep="\t")
            continue
        minx, miny, maxx, maxy = unary_union(list(parts.values())).bounds
        areas = {m: round(g.area, 2) for m, g in parts.items()}
        paint_geom = MultiLineString(paint) if paint else None
        result.append({
            "article": name[:-1], "block": name, "label": label,
            "bbox": [round(minx, 2), round(miny, 2), round(maxx, 2), round(maxy, 2)],
            "size_mm": [round(maxx - minx, 2), round(maxy - miny, 2)],
            "area_mm2": areas,
            "weight_kg_m": round(sum(areas[m] * DENSITY[m] for m in areas), 3),
            "source": kind, "hatch_miss": miss,
            # only aluminium is powder-coated; polyamide/insulation are never painted
            "parts": {m: poly_json(g, paint_geom if m == "aluminium" else None) for m, g in parts.items()},
            "paint": paint,
        })
        print(name, kind, miss, sep="\t")
    with open(dst, "w") as f:
        json.dump({"source": src, "units": "mm", "profiles": result}, f, separators=(",", ":"))
    print(f"\nextracted {len(result)}/{len(names)}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
