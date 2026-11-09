import { useMemo, useState } from "react";
import type { Catalog, Inputs, Terrain } from "../core/types";
import type { Layout } from "../core/layout";
import { DOOR, VARIANTS, requiredUg, tintOf, type Result } from "../core/rules";
import { TERRAINS } from "../core/wind";
import { Dot, RangeSlider, Section, Seg, Slider, Toggle } from "./Controls";

const TABS = ["Building", "Climate", "Glass", "System", "Report"] as const;
type Tab = (typeof TABS)[number];

// Jotun powder coatings: RAL placeholders until the Jotun library is extracted
export const COATINGS = [
  { name: "RAL 7016 Anthracite", hex: "#383e42" }, { name: "RAL 9016 Traffic white", hex: "#f1f0ea" },
  { name: "RAL 9006 White aluminium", hex: "#a5a8a6" }, { name: "RAL 9005 Jet black", hex: "#0e0e10" },
  { name: "RAL 7035 Light grey", hex: "#cbd0cc" }, { name: "RAL 7021 Black grey", hex: "#2f3234" },
  { name: "RAL 8019 Grey brown", hex: "#3f3a3a" }, { name: "Bronze (metallic)", hex: "#6b5a45" },
];

interface Props { cat: Catalog; inp: Inputs; lay: Layout; res: Result; set: (p: Partial<Inputs>) => void }

export function Panel(p: Props) {
  const [tab, setTab] = useState<Tab>("Building");
  const fails = p.res.checks.filter(c => c.status === "fail").length;
  return (
    <aside className="panel" data-theme="dark">
      <nav className="tabs" role="tablist">
        {TABS.map(t => (
          <button key={t} role="tab" aria-selected={t === tab} className={t === tab ? "on" : ""} onClick={() => setTab(t)}>
            {t}{t === "Report" && fails > 0 && <span className="badge">{fails}</span>}
          </button>
        ))}
      </nav>
      <div className="panel-body">
        {tab === "Building" && <BuildingTab {...p} />}
        {tab === "Climate" && <ClimateTab {...p} />}
        {tab === "Glass" && <GlassTab {...p} />}
        {tab === "System" && <SystemTab {...p} />}
        {tab === "Report" && <ReportTab {...p} />}
      </div>
      <footer className="panel-foot">Mockup data · not for engineering use</footer>
    </aside>
  );
}

function BuildingTab({ inp, lay, set }: Props) {
  return (
    <>
      <Section title="Height" aside={<b>{lay.height.toFixed(1)} m</b>}>
        <Slider label="Storeys above ground" value={inp.storeys} min={1} max={12} onChange={v => set({ storeys: v })} />
        <Slider label="Storey height" value={inp.storeyHeight} min={3} max={4.5} step={0.1} unit="m" format={v => v.toFixed(1)} onChange={v => set({ storeyHeight: v })}
          hint="Each CW 86-EF element spans one storey, so this is the mullion span." />
        <Slider label="Ground floor height" value={inp.groundHeight} min={3} max={6} step={0.1} unit="m" format={v => v.toFixed(1)} onChange={v => set({ groundHeight: v })} />
      </Section>
      <Section title="Plan">
        <Slider label="Length" value={inp.length} min={24} max={70} unit="m" onChange={v => set({ length: v })} />
        <Slider label="Depth (arc diameter)" value={inp.depth} min={12} max={30} unit="m" onChange={v => set({ depth: v })} />
        <Slider label="Mullion module" value={inp.module} min={1.2} max={2.4} step={0.05} unit="m" format={v => v.toFixed(2)} onChange={v => set({ module: v })}
          hint={`Widest bay ${lay.maxBay.toFixed(2)} m; a wider module loads each mullion more.`} />
        <Toggle label="Top floor setback" hint="Terrace at the arc end, glass balustrade" checked={inp.setback} onChange={v => set({ setback: v })} />
        <Toggle label="Sliding doors on the ground floor" hint="CP 130 lift-and-slide along the front" checked={inp.doors} onChange={v => set({ doors: v })} />
      </Section>
    </>
  );
}

function ClimateTab({ inp, res, set }: Props) {
  const kmh = Math.round(inp.windSpeed * 3.6);
  const move = 23e-6 * inp.storeyHeight * 1000 * (inp.tMax - inp.tMin);
  return (
    <>
      <Section title="Wind">
        <Slider label="Basic wind speed" value={inp.windSpeed} min={18} max={45} step={0.5} unit="m/s" format={v => v.toFixed(1)}
          hint={`${kmh} km/h, 10-minute mean at 10 m (EN 1991-1-4)`} onChange={v => set({ windSpeed: v })} />
        <Seg label="Terrain" value={inp.terrain} onChange={(v: Terrain) => set({ terrain: v })}
          options={(Object.keys(TERRAINS) as Terrain[]).map(k => ({ v: k, label: TERRAINS[k].label.split(" ")[0], title: TERRAINS[k].label }))} />
        <dl className="facts">
          <dt>Peak pressure at the top</dt><dd>{(res.wind.qp / 1000).toFixed(2)} kPa</dd>
          <dt>Design pressure on the facade</dt><dd>{(res.wind.w / 1000).toFixed(2)} kPa</dd>
        </dl>
      </Section>
      <Section title="Operating temperature">
        <RangeSlider label="Range" lo={inp.tMin} hi={inp.tMax} min={-40} max={55} unit="°C" onChange={(lo, hi) => set({ tMin: lo, tMax: hi })}
          hint="The coldest day sets the thermal variant and the glass insulation; the range sets the movement the joints take." />
        <dl className="facts">
          <dt>Glass needs</dt><dd>Ug ≤ {requiredUg(inp.tMin)} W/m²K</dd>
          <dt>Variants offered</dt><dd>{VARIANTS.filter(v => inp.tMin >= v.minTemp).map(v => v.id).join(" · ") || "none"}</dd>
          <dt>Movement per storey</dt><dd>{move.toFixed(1)} mm</dd>
        </dl>
      </Section>
    </>
  );
}

function GlassTab({ cat, inp, res, set }: Props) {
  const f = inp.glassFilter;
  const setF = (x: Partial<Inputs["glassFilter"]>) => set({ glassFilter: { ...f, ...x } });
  const [showAll, setShowAll] = useState(false);
  const sel = res.glass?.id;
  const opts = useMemo(() => [...res.glassOptions].sort((a, b) => Number(b.glass.id === sel) - Number(a.glass.id === sel) || Number(b.ok) - Number(a.ok)), [res.glassOptions, sel]);
  const ok = opts.filter(o => o.ok).length;
  const list = showAll ? opts : opts.filter(o => o.ok);
  return (
    <>
      <Section title="Narrow the glass" aside={<span>{ok} of {cat.glasses.length}</span>}>
        <Seg label="Unit" value={f.unit} onChange={v => setF({ unit: v })} options={[{ v: "all", label: "All" }, { v: "double", label: "Double" }, { v: "triple", label: "Triple" }]} />
        <Seg label="Laminated" value={f.laminated} onChange={v => setF({ laminated: v })} options={[{ v: "any", label: "Any" }, { v: "yes", label: "Yes" }, { v: "no", label: "No" }]} />
        <Seg label="Tint" value={f.tint} onChange={v => setF({ tint: v })}
          options={[{ v: "all", label: "All" }, { v: "neutral", label: "Neutral" }, { v: "extraclear", label: "Extra" }, { v: "ultraclear", label: "Ultra" }, { v: "deepblue", label: "Blue" }]} />
        <Slider label="Min. light transmission" value={f.ltMin} min={0} max={70} unit="%" onChange={v => setF({ ltMin: v })} />
      </Section>
      <Section title="Şişecam Prosol T 60 One" aside={<button className="link" onClick={() => setShowAll(!showAll)}>{showAll ? "Matching only" : "Show excluded"}</button>}>
        <ul className="glass-list">
          {list.map(({ glass: g, ok, reasons }) => {
            const rgb = g.reflection_rgb ?? [120, 130, 130];
            return (
              <li key={g.id}>
                <button className={`glass ${g.id === res.glass?.id ? "on" : ""} ${ok ? "" : "off"}`} disabled={!ok}
                  onClick={() => set({ glassId: g.id })} title={ok ? g.build_up : reasons.join("\n")}>
                  <span className="sw" style={{ background: `linear-gradient(135deg, rgb(${rgb.join(",")}) 0 55%, rgba(${(g.transmission_rgb ?? rgb).join(",")}) 55%)` }} />
                  <span className="g-main">
                    <span className="g-name">{g.name.replace("SolarControlLow-EGlass", "Solar control").replace(" on", " on ")}</span>
                    <span className="g-meta">{g.unit_type.split(" ")[0]} · {g.thickness_mm} mm · {g.weight_kg_m2} kg/m² · Ug {g.ug_w_m2k} · LT {g.light_transmission_pct}% · g {g.solar_factor_g_pct}%</span>
                    {!ok && <span className="g-why">{reasons[0]}</span>}
                  </span>
                </button>
              </li>
            );
          })}
          {!list.length && <li className="empty">No glass matches. Loosen a filter or the temperature range.</li>}
        </ul>
        <p className="hint">{cat.glass_source}. Tint family: {res.glass ? tintOf(res.glass) : "–"}.</p>
      </Section>
    </>
  );
}

function SystemTab({ inp, res, set, cat }: Props) {
  return (
    <>
      <Section title="Reynaers CW 86-EF variant">
        <ul className="variants">
          <li>
            <button className={inp.variant === "auto" ? "on" : ""} onClick={() => set({ variant: "auto" })}>
              <span className="v-name">Automatic</span><span className="v-sub">lightest variant that passes every check</span>
            </button>
          </li>
          {res.variants.map(v => {
            const p = cat.profiles[v.variant.mullion];
            const chosen = res.variant?.variant.id === v.variant.id;
            return (
              <li key={v.variant.id}>
                <button className={`${inp.variant === v.variant.id ? "on" : ""} ${chosen ? "chosen" : ""}`} onClick={() => set({ variant: v.variant.id })}>
                  <span className="v-name"><Dot status={v.ok ? "ok" : "fail"} />{v.variant.name}</span>
                  <span className="v-sub">2 × {p.article} · Ix {p.pair?.Ix_cm4} cm⁴ · {p.weight_kg_m} kg/m · Uf {v.variant.uf}</span>
                  <span className="v-sub">deflection {v.deflection.toFixed(1)} / {v.deflectionLimit.toFixed(1)} mm · glass {v.variant.glass[0]}–{v.variant.glass[1]} mm</span>
                  {v.reasons.map(r => <span key={r} className="g-why">{r}</span>)}
                </button>
              </li>
            );
          })}
        </ul>
      </Section>
      <Section title="Look">
        <Seg label="Glazing" value={inp.look} onChange={v => set({ look: v })}
          options={[{ v: "CG", label: "Cassette (caps)", title: "Aluminium caps outside" }, { v: "SG", label: "Structural", title: "Glass only, 22 mm joints" }]} />
        <div className="swatches">
          {COATINGS.map(c => (
            <button key={c.hex} title={c.name} className={c.hex === inp.coating ? "on" : ""} style={{ background: c.hex }} onClick={() => set({ coating: c.hex })} />
          ))}
        </div>
        <p className="hint">Coating: {COATINGS.find(c => c.hex === inp.coating)?.name} (Jotun placeholder)</p>
      </Section>
      {inp.doors && (
        <Section title="Ground floor doors · CP 130">
          {res.door ? (
            <dl className="facts">
              <dt>System</dt><dd><Dot status={res.door.ok ? "ok" : "fail"} />{res.door.system ?? "not possible"}</dd>
              <dt>Vent size</dt><dd>{res.door.ventWidth.toFixed(2)} × {res.door.ventHeight.toFixed(2)} m</dd>
              <dt>Vent weight</dt><dd>{res.door.ventWeight.toFixed(0)} kg (max 300 / LS 400)</dd>
              <dt>Glass range</dt><dd>{DOOR.glass[0]}–{DOOR.glass[1]} mm</dd>
              {res.door.reason && <><dt>Why</dt><dd>{res.door.reason}</dd></>}
            </dl>
          ) : <p className="hint">Pick a glass first.</p>}
        </Section>
      )}
    </>
  );
}

function ReportTab({ res }: Props) {
  const nf = (v: number, d = 1) => v.toLocaleString("en-GB", { maximumFractionDigits: d, minimumFractionDigits: d });
  return (
    <>
      <Section title="Checks">
        <ul className="checks">
          {res.checks.map(c => (
            <li key={c.id} title={c.note}>
              <Dot status={c.status} />
              <span className="c-label">{c.label}</span>
              <span className="c-val">{c.value}</span>
              <span className="c-lim">{c.limit}</span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Bill of materials">
        <table className="bom">
          <tbody>
            {res.bom.map(b => (
              <tr key={b.item + b.article}>
                <td><span className="b-item">{b.item}</span><span className="b-art">{b.article}</span></td>
                <td className="num">{nf(b.qty, b.unit === "pcs" ? 0 : 1)} {b.unit}</td>
                <td className="num">{b.kg ? `${nf(b.kg / 1000, 2)} t` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="facts">
          <dt>Facade area</dt><dd>{nf(res.totals.facadeM2, 0)} m²</dd>
          <dt>Glass</dt><dd>{nf(res.totals.glassM2, 0)} m² · {nf(res.totals.glassT, 1)} t</dd>
          <dt>Aluminium</dt><dd>{nf(res.totals.aluT, 2)} t</dd>
          <dt>Facade U-value</dt><dd>{res.ucw.toFixed(2)} W/m²K</dd>
        </dl>
        <p className="hint">Profile metres are element joints only (no glazing beads, gaskets or brackets). Weights are calculated from the sections.</p>
      </Section>
    </>
  );
}
