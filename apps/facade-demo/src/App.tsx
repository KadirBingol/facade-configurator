import { useEffect, useMemo, useRef, useState } from "react";
import type { Catalog, Inputs } from "./core/types";
import { buildLayout } from "./core/layout";
import { evaluate } from "./core/rules";
import { FacadeViewer } from "./viewer/FacadeViewer";
import { Panel } from "./ui/Panel";
import { Dot } from "./ui/Controls";
import { TimeOfDay, type Tod } from "./ui/TimeOfDay";

const DEFAULTS: Inputs = {
  storeys: 6, storeyHeight: 3.8, groundHeight: 4.2,           // 27.0 m
  length: 44, depth: 18, module: 1.5, setback: true, doors: true,
  windSpeed: 24, terrain: "III", tMin: -10, tMax: 38,
  variant: "auto", look: "CG", glassId: "neutral62-44-6-16-44-2",
  glassFilter: { unit: "all", laminated: "any", tint: "all", ltMin: 0 },
  coating: "#383e42",
};

export default function App() {
  const [cat, setCat] = useState<Catalog | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [inp, setInp] = useState<Inputs>(DEFAULTS);
  const [tod, setTod] = useState<Tod>({ hour: 14, north: 0 });
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<FacadeViewer | null>(null);

  useEffect(() => {
    fetch("data/catalog.json").then(r => r.json()).then(setCat).catch(e => setErr(String(e)));
  }, []);

  useEffect(() => {
    if (!host.current) return;
    const v = new FacadeViewer(host.current);
    viewer.current = v;
    (window as unknown as { __viewer: FacadeViewer }).__viewer = v;
    return () => v.dispose();
  }, []);

  const lay = useMemo(() => buildLayout(inp), [inp]);
  const res = useMemo(() => (cat ? evaluate(inp, cat, lay) : null), [cat, inp, lay]);

  // keep the glass choice inside the narrowed list
  useEffect(() => {
    if (!res) return;
    const cur = res.glassOptions.find(o => o.glass.id === inp.glassId);
    if (!cur?.ok) {
      const first = res.glassOptions.find(o => o.ok);
      if (first && first.glass.id !== inp.glassId) setInp(p => ({ ...p, glassId: first.glass.id }));
    }
  }, [res, inp.glassId]);

  useEffect(() => { if (cat) viewer.current?.setCatalog(cat); }, [cat]);
  useEffect(() => {
    if (!cat || !res || !viewer.current) return;
    const id = requestAnimationFrame(() => viewer.current!.update(cat, inp, lay, res));
    return () => cancelAnimationFrame(id);
  }, [cat, inp, lay, res]);

  useEffect(() => { viewer.current?.setDaylight(tod.hour, tod.north); }, [tod]);

  const set = (p: Partial<Inputs>) => setInp(x => ({ ...x, ...p }));
  const fails = res?.checks.filter(c => c.status === "fail") ?? [];
  const warns = res?.checks.filter(c => c.status === "warn") ?? [];

  return (
    <div className="app">
      <div className="canvas" ref={host} />
      <header className="toolbar">
        <div className="brand">
          <span className="logo">◢</span>
          <span><b>Facade System Configurator</b><small>Reynaers · Şişecam · Jotun — demo</small></span>
        </div>
        <span className="chip warn-chip" title="Section properties are real; system rules are placeholders.">Mockup data</span>
      </header>
      {err && <div className="error">Could not load data/catalog.json: {err}</div>}
      {cat && res && (
        <>
          <TimeOfDay tod={tod} set={setTod} />
          <Panel cat={cat} inp={inp} lay={lay} res={res} set={set} />
          <div className="summary">
            <div className="s-status">
              <Dot status={fails.length ? "fail" : warns.length ? "warn" : "ok"} />
              {fails.length ? `${fails.length} check${fails.length > 1 ? "s" : ""} failing` : warns.length ? `Passes with ${warns.length} note${warns.length > 1 ? "s" : ""}` : "All checks pass"}
            </div>
            {fails.slice(0, 2).map(f => <div key={f.id} className="s-fail">{f.label}: {f.value} ({f.limit})</div>)}
            <div className="s-grid">
              <span>Height</span><b>{lay.height.toFixed(1)} m</b>
              <span>System</span><b>{res.variant ? `CW 86-EF ${res.variant.variant.id}` : "–"}</b>
              <span>Mullion</span><b>{res.variant ? `2 × ${res.variant.variant.mullion}` : "–"}</b>
              <span>Glass</span><b>{res.glass ? `${res.glass.thickness_mm} mm · ${res.glass.weight_kg_m2} kg/m²` : "–"}</b>
              <span>Wind</span><b>{(res.wind.w / 1000).toFixed(2)} kPa</b>
              <span>Ucw</span><b>{res.ucw.toFixed(2)} W/m²K</b>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
