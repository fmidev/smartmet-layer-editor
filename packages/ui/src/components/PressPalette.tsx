// The CMYK palette of a press product (press.palette, press-layers.md §3): exact C, M, Y, K percentages for RGB
// colours of the page. Colours of the rendered page that are not in the palette are listed, to be added.

import { useEffect, useState } from "react";
import { customerFilePath, useCustomerFile } from "../press/customerFile";
import { Fold } from "./Fold";

const HEX = /^#[0-9a-f]{6}$/;
const INKS = ["C", "M", "Y", "K"] as const;

/** #rgb, #rrggbb and rgb(r,g,b) colours of an SVG text, as lowercase #rrggbb, most used first. */
export function pageColours(svg: string): string[] {
  const counts = new Map<string, number>();
  const add = (c: string) => counts.set(c, (counts.get(c) ?? 0) + 1);
  for (const m of svg.matchAll(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g)) {
    const h = m[1]!.toLowerCase();
    add(`#${h.length === 3 ? [...h].map((x) => x + x).join("") : h}`);
  }
  for (const m of svg.matchAll(/rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/g))
    add(`#${[m[1], m[2], m[3]].map((v) => Math.min(255, Number(v)).toString(16).padStart(2, "0")).join("")}`);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
}

/** A first guess of the inks of an RGB colour (device CMYK, no profile): to be checked for print. */
export function naiveCmyk(hex: string): number[] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const k = 1 - Math.max(r!, g!, b!);
  if (k >= 1) return [0, 0, 0, 100];
  const pct = (v: number) => Math.round(((1 - v - k) / (1 - k)) * 100);
  return [pct(r!), pct(g!), pct(b!), Math.round(k * 100)];
}

export function PressPalette({ productFile, palette, svgText, notify }: {
  productFile: string; palette: string; svgText: string | undefined; notify: (n: { kind: "error" | "note"; text: string }) => void;
}) {
  const where = customerFilePath(productFile, palette, "palette");
  const { file, busy, edit } = useCustomerFile(typeof where === "string" ? where : undefined, notify);
  if (typeof where !== "string") return <p className="error">{where.error}</p>;
  if (file.state === "loading") return <p className="note">Reading {where}…</p>;
  if (file.state === "invalid") return <p className="error">{where}: {file.reason}</p>;

  const doc = file.state === "ok" ? file.doc : {};
  const entries = Object.entries(doc);
  const known = new Set(entries.map(([k]) => k.toLowerCase()));
  const dupes = entries.map(([k]) => k.toLowerCase()).filter((k, i, a) => a.indexOf(k) !== i);
  const missing = svgText ? pageColours(svgText).filter((c) => !known.has(c)) : [];
  const set = (key: string, inks: number[], label: string) => { void edit([{ op: "set", path: [key], value: inks }], label); };

  return (
    <section className="press-palette" aria-label="CMYK palette">
      <Fold id="palette" defaultOpen title={<>CMYK palette <span className="note">{where}{file.state === "missing" ? " (not created yet)" : ""}</span></>}>
      {dupes.length > 0 && <p className="error">The same colour twice (keys are not case sensitive): {[...new Set(dupes)].join(", ")}</p>}
      <table className="press-palette-table">
        <thead><tr><th /><th>RGB</th>{INKS.map((i) => <th key={i}>{i}</th>)}<th /></tr></thead>
        <tbody>
          {entries.map(([key, v]) => {
            const inks = Array.isArray(v) && v.length === 4 && v.every((x) => typeof x === "number") ? (v as number[]) : undefined;
            return (
              <tr key={key}>
                <td><span className="swatch" style={{ background: HEX.test(key.toLowerCase()) ? key : "transparent" }} /></td>
                <td className={HEX.test(key.toLowerCase()) ? undefined : "error"} title={HEX.test(key.toLowerCase()) ? undefined : "Not a #rrggbb colour"}>{key}</td>
                {INKS.map((ink, i) => (
                  <td key={ink}>
                    {inks
                      ? <Ink label={`${ink} of ${key}`} value={inks[i]!} disabled={busy} onApply={(n) => { const next = [...inks]; next[i] = n; set(key, next, `Palette ${key}`); }} />
                      : i === 0 ? <span className="error">not four numbers</span> : null}
                  </td>
                ))}
                <td><button className="link" disabled={busy} aria-label={`Remove ${key}`} onClick={() => { void edit([{ op: "remove", path: [key] }], `Remove ${key} from the palette`); }}>remove</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <AddColour disabled={busy} known={known} onAdd={(hex) => set(hex, naiveCmyk(hex), `Add ${hex} to the palette`)} />
      {missing.length > 0 && (
        <div className="press-palette-missing">
          <p className="note">Colours of this page not in the palette (they go through the ICC profile). Adding one starts from a rough estimate; check it for print.</p>
          {missing.slice(0, 40).map((c) => (
            <button key={c} className="chip" disabled={busy} title={`Add ${c}`} onClick={() => set(c, naiveCmyk(c), `Add ${c} to the palette`)}>
              <span className="swatch" style={{ background: c }} />{c}
            </button>
          ))}
        </div>
      )}
      </Fold>
    </section>
  );
}

function Ink({ label, value, disabled, onApply }: { label: string; value: number; disabled: boolean; onApply: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(String(value)); setBad(false); }, [value]);
  const apply = () => {
    if (text === String(value)) return;
    const n = Number(text);
    if (text.trim() === "" || !Number.isFinite(n) || n < 0 || n > 100) { setBad(true); return; }
    onApply(n);
  };
  return <input aria-label={label} aria-invalid={bad} className={bad ? "bad" : undefined} disabled={disabled} size={4} inputMode="decimal" value={text}
    onChange={(e) => { setText(e.target.value); setBad(false); }} onBlur={apply} onKeyDown={(e) => { if (e.key === "Enter") apply(); }} />;
}

function AddColour({ disabled, known, onAdd }: { disabled: boolean; known: Set<string>; onAdd: (hex: string) => void }) {
  const [text, setText] = useState("");
  const hex = text.trim().toLowerCase();
  const ok = HEX.test(hex) && !known.has(hex);
  return (
    <p className="press-add">
      <input aria-label="New palette colour" placeholder="#rrggbb" value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && ok) { onAdd(hex); setText(""); } }} />
      <button disabled={disabled || !ok} title={known.has(hex) ? "Already in the palette" : undefined} onClick={() => { onAdd(hex); setText(""); }}>Add colour</button>
    </p>
  );
}
