// Time-of-day control, after the brc-configurator panel: toggle button, time label, presets,
// time slider and site orientation ("sun rotation" in brc).
import { useState } from "react";
import { formatHour, SUNRISE, SUNSET } from "../viewer/daylight";

const PRESETS: { label: string; hour: number }[] = [
  { label: "Dawn", hour: 6.3 }, { label: "Morning", hour: 9 }, { label: "Noon", hour: 13 },
  { label: "Evening", hour: 19.2 }, { label: "Night", hour: 22.5 },
];

export interface Tod { hour: number; north: number }

export function TimeOfDay({ tod, set }: { tod: Tod; set: (t: Tod) => void }) {
  const [open, setOpen] = useState(false);
  const isNight = tod.hour < SUNRISE || tod.hour > SUNSET;
  return (
    <div className={`tod ${open ? "open" : ""}`}>
      {open && (
        <div className="tod-panel">
          <div className="tod-head">
            <b>{formatHour(tod.hour)}</b>
            <div className="tod-presets">
              {PRESETS.map(p => (
                <button key={p.label} className={Math.abs(p.hour - tod.hour) < 0.05 ? "on" : ""} onClick={() => set({ ...tod, hour: p.hour })}>{p.label}</button>
              ))}
            </div>
          </div>
          <label className="tod-slider">
            <span>Time of day</span>
            <input type="range" min={0} max={24} step={0.05} value={tod.hour} onChange={e => set({ ...tod, hour: +e.target.value })} />
            <span className="tod-scale"><i>00</i><i>06</i><i>12</i><i>18</i><i>24</i></span>
          </label>
          <label className="tod-slider">
            <span>Site orientation <em>{Math.round(tod.north)}°</em></span>
            <input type="range" min={0} max={360} step={1} value={tod.north} onChange={e => set({ ...tod, north: +e.target.value })} />
          </label>
        </div>
      )}
      <button className={`tod-btn ${open ? "on" : ""}`} onClick={() => setOpen(o => !o)} title="Time of day">
        <span className="tod-icon">{isNight ? "☾" : "☀"}</span>
        <span>{formatHour(tod.hour)}</span>
        <small>Time of day</small>
      </button>
    </div>
  );
}
