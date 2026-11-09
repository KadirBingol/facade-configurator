import type { ReactNode } from "react";

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-title"><span>{title}</span>{aside && <span className="aside">{aside}</span>}</div>
      {children}
    </section>
  );
}

export function Slider({ label, value, min, max, step = 1, unit, format, onChange, hint }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string;
  format?: (v: number) => string; onChange: (v: number) => void; hint?: string;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <label className="slider">
      <span className="row-head"><span className="label">{label}</span><span className="value">{format ? format(value) : value}{unit && <small> {unit}</small>}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} style={{ "--pct": `${pct}%` } as React.CSSProperties}
        onChange={e => onChange(Number(e.target.value))} />
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

/** two-thumb range slider (two overlaid range inputs) */
export function RangeSlider({ label, lo, hi, min, max, step = 1, unit, onChange, hint }: {
  label: string; lo: number; hi: number; min: number; max: number; step?: number; unit?: string;
  onChange: (lo: number, hi: number) => void; hint?: string;
}) {
  const p0 = ((lo - min) / (max - min)) * 100, p1 = ((hi - min) / (max - min)) * 100;
  return (
    <label className="slider range">
      <span className="row-head"><span className="label">{label}</span><span className="value">{lo} … {hi}{unit && <small> {unit}</small>}</span></span>
      <span className="range-track" style={{ "--p0": `${p0}%`, "--p1": `${p1}%` } as React.CSSProperties}>
        <input type="range" min={min} max={max} step={step} value={lo} aria-label={`${label} minimum`}
          onChange={e => onChange(Math.min(Number(e.target.value), hi - step), hi)} />
        <input type="range" min={min} max={max} step={step} value={hi} aria-label={`${label} maximum`}
          onChange={e => onChange(lo, Math.max(Number(e.target.value), lo + step))} />
      </span>
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Seg<T extends string>({ label, value, options, onChange }: {
  label?: string; value: T; options: { v: T; label: string; title?: string }[]; onChange: (v: T) => void;
}) {
  return (
    <div className="seg-row">
      {label && <span className="label">{label}</span>}
      <div className="seg">
        {options.map(o => (
          <button key={o.v} type="button" title={o.title} className={o.v === value ? "on" : ""} onClick={() => onChange(o.v)}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

export function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="toggle">
      <span><span className="label">{label}</span>{hint && <span className="hint">{hint}</span>}</span>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span className="switch" aria-hidden />
    </label>
  );
}

export function Dot({ status }: { status: "ok" | "warn" | "fail" }) {
  return <span className={`dot ${status}`} aria-label={status} />;
}
