# Tools

## profile-extract: Reynaers DWGs → product library

```bash
# 1. DWG -> DXF (ODA File Converter, installed at C:\Program Files\ODA)
"C:/Program Files/ODA/ODAFileConverter 27.1.0/ODAFileConverter.exe" <in_dir> <out_dir> ACAD2018 DXF 0 1 "*.dwg"

# 2. DXFs -> per-product library  (pip install ezdxf shapely)
python tools/profile-extract/build_library.py \
  "assets/02_in-house/001-aluminum-systems_reynaers/ConceptPatio-130" \
  "<dxf>/Profile poster-CP130.dxf" \
  "<dxf>/CP 130 Architect Catalogue.dxf" "<dxf>/CP 130-LS Architect Catalogue.dxf" "<dxf>/CP 130-LS Pocket Architect Catalogue.dxf"
```

```bash
# ConceptWall 86: the catalogue is one DWG per detail; pass them all (skip the CW86-EF_3d* views)
python tools/profile-extract/build_library.py   "assets/02_in-house/001-aluminum-systems_reynaers/ConceptWall-86"   "<dxf>/Profile poster - ConceptWall 86.dxf" $(ls <dxf>/CW86-EF_*.dxf | grep -v _3d)
```

The first argument is the output folder; it is rebuilt from scratch. ODA is called again internally to write the DWGs.
Each run also refreshes `systems.json` in the parent folder, which lists every built system for the viewer.

### Sources
- **Profile poster:** the main source for aluminium profiles. It is the only file with the `RI-PAINT` coating line.
- **Architect catalogues:**
  - gaskets (`RI-GASKET`) and accessories (`RI-ACCESS`)
  - profiles that aren't on the poster
  - extra drawings of poster articles with a suffix (`B`, `BV1` …), stored as variants
  - When the same drawing appears in several files or under several spellings, the candidate with the best geometry source wins (then the first file).
- **Block-name clean-up** (catalogue names are inconsistent):
  - a dropped leading zero is restored (`070100b` → 007.0100 B, `220036V1` → 022.0036 V1)
  - Inventor ids are stripped (`0070161b_10253691_657` → 007.0161 B)
  - suffix case is ignored (`v1` = `V1`); dotted names are read (`056.6361.00`)
  - glass, screws and other unnumbered blocks (`GLAS_24`, `M6`, `scr` …) are skipped
- **Category:** gasket/accessory layers decide; article families 050–079 are always accessories; a variant drawn on layer 0 follows its article's other drawings.

### Output (`<System>/`)
- `index.json`: every product with its variants. `tools/profile-viewer` reads this.
- One folder per product, `<category>/<article>/`, where the category is `profiles`, `gaskets` or `accessories`. Each variant has three files:
  - `<id>.dwg`: the product's own drawing, the source block copied 1:1 into model space (mm, AutoCAD 2018)
  - `<id>.json`: section geometry
  - `<id>.svg`: section preview
- `<id>` is the article (`006.1986`), or the article plus its variant (`080.9114_V1`, `006.1914_BV1`).

### `<id>.json` fields
- `article`, `variant`, `category`, `block`, `source_file`
- `placed_on_sheet`: false for blocks that are defined in the poster but not placed on the sheet
- `bbox`, `size_mm`, `area_mm2` (per material)
- `weight_kg_m`: calculated from the area, not Reynaers' catalogue figure
- `source`: how the geometry was built
  - `outline+hatch`: outline faces classified by their hatch (the most exact)
  - `hatch`: the raw hatch, used when the outline doesn't close
  - `outline-evenodd`: the main material isn't hatched (catalogue "B" drawings), so it is filled from the closed outlines using even-odd, which leaves the chambers hollow
  - `outline`: every closed face is filled with the main material
- `parts.{aluminium|polyamide|insulation|epdm|accessory}[]`: `{outer, holes, coat}`
  - `outer` and `holes` are point lists in mm.
  - `coat[ring][segment]` is 1 if that face gets powder coat.
- `coat_source`:
  - `RI-PAINT`: the face lies within 1.3 mm of the paint line, which Reynaers draws 1.0 mm off the painted surface.
  - `assumed-outer`: catalogue drawing with no paint line; the whole outer contour is treated as coated.
  - `none`
- `catalogue_fit` (poster profiles only): the mirror, rotation and translation that place the poster section onto the same article's catalogue block. Catalogue blocks share the system's reference origin.

### Known limits
- Brush seals (081.9xxx) and 080.9419 are mostly drawn with open lines, so only their closed outlines (the base strip) are modelled.
- 406.0090, 406.0094 and 130.0029 have small gaps where dimension text cut the hatch.

`extract_profiles.py` holds the geometry functions. Run on its own (`extract_profiles.py <poster.dxf> <out.json>`), it still writes a single poster JSON, which `contact_sheet.py` turns into QA sheets.

## profile-viewer: three.js test bench

Serve the repo root and open the viewer:

```bash
python -m http.server 8765 --bind 127.0.0.1
# http://127.0.0.1:8765/tools/profile-viewer/index.html?s=ConceptWall-86&a=007.0100
```

- System picker fed by `systems.json` (`?s=<System>`); `?data=<index.json>` still loads one index directly.

- Category tabs (profiles, gaskets, accessories), article search, and a variant picker for articles with several drawings.
- Custom extrusion: per-face material groups, smooth normals on arcs, UVs in metres, optional 45° mitres. Bar and mitred-frame modes.
- RAL placeholder colours and finishes. Powder coat goes only on faces marked as coated; gaskets are EPDM.
- GLB export with named materials (`coating`, `aluminium_mill`, `polyamide`, `insulation`, `epdm`, `accessory`, `glass`).

## glass-extract: Şişecam IFC → glass library

```bash
python tools/glass-extract/extract_sisecam.py \
  assets/01_outsource/003_architectural-glass_sisecam/sisecam-prosol-t-60-one \
  assets/02_in-house/003_architectural-glass_sisecam/sisecam-prosol-t-60-one/glass-library.json
```

- Reads the property sets of the CWP (curtain wall panel) IFCs; one IFC holds several build-ups. 116 glass types.
- Weight is calculated from the panes (glass 2.5 kg/m² per mm, PVB 1.07); Şişecam's `Glass_Unit_Weight` has no unit, so it is kept raw.

## demo-data: bundle for apps/facade-demo

```bash
python tools/demo-data/build_demo_data.py . apps/facade-demo/public
```

Writes `public/data/catalog.json` (CW 86-EF half-mullions as pairs, CP 130 frame/vent, glass library) with section
properties calculated from the extracted sections (007.0100 Ix 114.76 cm⁴ vs Reynaers 114.763), and copies the HDRI.
