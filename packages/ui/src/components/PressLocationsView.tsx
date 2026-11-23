// Maintenance view: every location of a customer's press products, grouped by name and coordinates. Renaming or
// moving a location changes it in all products at once (one undo step).

import { useCallback, useEffect, useState } from "react";
import { locationEdits, spreadNames, type LocationGroup } from "@smartmet-layer-editor/core";
import type { PressLocationsDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { saveBatch } from "../edit/session";
import { formatRoute } from "../route";

export function PressLocationsView({ customer }: { customer: string }) {
  const [dto, setDto] = useState<PressLocationsDto>();
  const [problem, setProblem] = useState<string>();
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string>();
  const load = useCallback(() => {
    api<PressLocationsDto>("/api/press/locations", { customer }).then((d) => { setDto(d); setProblem(undefined); },
      (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
  }, [customer]);
  useEffect(load, [load]);

  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!dto) return <p className="note">Reading the press products of {customer}…</p>;

  const change = async (g: LocationGroup, c: { name?: string; longitude?: number; latitude?: number }) => {
    const per = locationEdits(g, c);
    if (per.size === 0) return;
    const hashes = new Map(dto.products.map((p) => [p.file, p.hash]));
    setBusy(true);
    try {
      const out = await saveBatch({
        edits: [...per].map(([file, json]) => ({ file, baseHash: hashes.get(file)!, json })),
        label: `Location ${g.name || "(no name)"} in ${per.size} product${per.size === 1 ? "" : "s"}`,
      });
      if (out.kind !== "saved") setProblem(out.kind === "conflict" ? `${out.conflict.file} changed meanwhile; reload the view.` : out.kind === "refused" ? out.reason : out.message);
    } finally { setBusy(false); load(); }
  };
  const key = (g: LocationGroup) => `${g.name}|${g.longitude}|${g.latitude}`;
  const f = filter.trim().toLowerCase();
  const groups = dto.groups.filter((g) => f === "" || g.name.toLowerCase().includes(f));
  const spread = spreadNames(dto.groups);
  const sameName = new Map<string, number>();
  for (const g of dto.groups) sameName.set(g.name, (sameName.get(g.name) ?? 0) + 1);

  return (
    <div className="press-locations-view">
      <header className="phead">
        <h2>Locations of {customer} press products</h2>
        <span className="note">{dto.groups.length} places in {dto.products.length} products. A change applies to every product listed for the place.</span>
      </header>
      <p><input aria-label="Filter locations" placeholder="Filter by name" value={filter} onChange={(e) => setFilter(e.target.value)} /></p>
      <table className="press-locations">
        <thead><tr><th>Name</th><th>Longitude</th><th>Latitude</th><th>Used in</th></tr></thead>
        <tbody>
          {groups.map((g) => {
            const k = key(g);
            const files = [...new Set(g.uses.map((u) => u.file))];
            return (
              <tr key={k}>
                <td>
                  <Cell label={`Name of ${g.name}`} value={g.name} disabled={busy} onApply={(t) => { void change(g, { name: t }); }} />
                  {spread.has(g.name) && <span className="warn" title={`The places named ${g.name} are ${spread.get(g.name)!.lat}° apart in latitude and ${spread.get(g.name)!.lon}° in longitude. Often a deliberate data point, but old coordinates in degrees.minutes read as decimal degrees are up to ~0.4° off.`}> ⚠ {Math.max(spread.get(g.name)!.lat, spread.get(g.name)!.lon)}° apart</span>}
                  {!spread.has(g.name) && (sameName.get(g.name) ?? 0) > 1 && <span className="note" title="The same name has other coordinates in other rows: often on purpose (data read at a representative point), sometimes a typo"> also elsewhere</span>}
                </td>
                <td><Cell label={`Longitude of ${g.name}`} numeric value={String(g.longitude)} disabled={busy} onApply={(t) => { void change(g, { longitude: Number(t) }); }} /></td>
                <td><Cell label={`Latitude of ${g.name}`} numeric value={String(g.latitude)} disabled={busy} onApply={(t) => { void change(g, { latitude: Number(t) }); }} /></td>
                <td>
                  <button className="link" aria-expanded={open === k} onClick={() => setOpen(open === k ? undefined : k)}>{files.length} product{files.length === 1 ? "" : "s"}{g.uses.length > files.length ? ` (${g.uses.length} uses)` : ""}</button>
                  {open === k && <ul>{files.map((file) => <li key={file}><a href={formatRoute({ view: "product", file, mode: "press" })}>{file.replace(/^dali\/customers\/[^/]+\/products\//, "")}</a></li>)}</ul>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Cell({ label, value, numeric, disabled, onApply }: { label: string; value: string; numeric?: boolean; disabled: boolean; onApply: (t: string) => void }) {
  const [text, setText] = useState(value);
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(value); setBad(false); }, [value]);
  const apply = () => {
    if (text === value) return;
    if (numeric && (text.trim() === "" || !Number.isFinite(Number(text)))) { setBad(true); return; }
    onApply(numeric ? text.trim() : text);
  };
  return <input aria-label={label} aria-invalid={bad} className={bad ? "bad" : undefined} disabled={disabled} value={text} inputMode={numeric ? "decimal" : undefined}
    onChange={(e) => { setText(e.target.value); setBad(false); }} onBlur={apply} onKeyDown={(e) => { if (e.key === "Enter") apply(); if (e.key === "Escape") setText(value); }} />;
}
