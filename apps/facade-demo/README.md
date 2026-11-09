# Facade configurator demo

Standalone Vite + React + three.js demo, styled like the monorepo configurators (tokens from
`packages/ui/theme/semanticColorTokens.css`, panel layout from the configurator UiLayer). It can move into the
monorepo after the Tier B design sign-off.

```bash
npm install
npm run data   # rebuilds public/data/catalog.json + copies the HDRI (python with shapely; run the extractors first)
npm run dev    # http://127.0.0.1:5181
```

## What it does
The sliders narrow the product options, and every exclusion says why:

| Input | Narrows |
|---|---|
| Operating temperature (min) | CW 86-EF variants offered (NI / JU / ST / HI) and the glass Ug required |
| Operating temperature (range) | thermal movement at the stack joint |
| Storeys, storey height | building height → wind pressure; storey height = mullion span |
| Wind speed, terrain | design pressure (EN 1991-1-4) → mullion deflection / stress (EN 13830 limits) |
| Mullion module | load per mullion, glass pane size |
| Glass (Şişecam library) | thickness → variants and CP 130 doors; weight → stack profile and door vent weight; Ug → Ucw |

`Automatic` picks the lightest CW 86-EF variant that passes everything.

## Code
- `src/core/` (no three.js): `layout.ts` D-plan bays per storey, `wind.ts` peak pressure, `rules.ts` options, checks, BOM.
- `src/viewer/`: `sections.ts` extrudes the real profile sections (instanced), `building.ts` slabs, joints, glass, doors,
  `FacadeViewer.ts` HDRI sky, sun from the HDRI, limited street-level orbit.
- `src/ui/`: panel tabs and controls.

## Data (MOCKUP)
- Profile sections and section properties: extracted Reynaers library (Ix checked against Reynaers' published values).
- Glass: Şişecam Prosol T 60 One IFC properties (116 build-ups); weight calculated from pane thicknesses.
- Placeholders, marked `(mockup)` in `rules.ts`: temperature per variant, Uf values, required Ug per climate,
  stack-joint movement capacity, ψ, bar length. Not for engineering use.
- Sky: Kloofendal 48d Partly Cloudy (Pure Sky), Poly Haven, CC0. The 2k HDR is used for reflections and ambient light
  (rotated to the time-of-day sun). The visible sky is a Preetham sky (`src/viewer/sky.ts`) with the photo's clouds laid
  over it; the clouds come from the tonemapped JPG resized to 8k (`npm run data`, needs pillow).
- Time of day (`src/viewer/daylight.ts`, `src/ui/TimeOfDay.tsx`) follows the brc-configurator time-of-day panel.
