// The region picker of a weather map (press regional maps design 2026-11-28): municipalities (or any areas of a
// configured table) by group, simplified together on the server ("coverage"), with one simplification shared by
// the customer's regional maps. The region is a shape file layers/shapes/region-<name>.json used as the map's
// fill (background), lines (overlay) and mask (inside); the map's area is fitted to its hand-placed towns.

import { useEffect, useMemo, useRef, useState } from "react";
import { sideBySideTimes, type JsonEdit, type JsonPath, type JsonValue } from "@smartmet-layer-editor/core";
import type { EditRequest, FileDto } from "@smartmet-layer-editor/server/dto";
import { api, post } from "../api";
import { useHelpTopic } from "../help/Help";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** The simplification of a new region when the customer has none yet, in page pixels. */
export const DEFAULT_REGION_TOLERANCE = 6;
const FILL = { fill: "#f3e6c8" };
const LINES = { fill: "none", stroke: "#ffffff", "stroke-width": "0.6" };
const PREFIX = "region-";

interface Source { id: string; title: string; crs: string; schema: string; table: string; key: string; name: string; group: string }
interface Area { key: number | string; name: string; group: string }
interface AreaFit { projection: { crs: string; x1: number; y1: number; x2: number; y2: number }; residual?: number; missing: (number | string)[]; note?: string;
  /** the size the server derived for a map that has none, and how far the block moves to the region's corner */
  size?: { width: number; height: number };
  shift?: { dx: number; dy: number } }
interface RegionFile { file: string; name: string; hash: string; value: Obj }

/** "Ylä-Savo" → "region-yla-savo". */
const fileName = (title: string): string =>
  PREFIX + title.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** The keys of `<key> IN (...)`. */
function keysOf(where: JsonValue | undefined): (number | string)[] {
  const m = typeof where === "string" ? /\bIN\s*\((.*)\)\s*$/i.exec(where) : null;
  if (!m) return [];
  return m[1]!.split(",").map((s) => s.trim()).filter(Boolean).map((s) => (/^'.*'$/.test(s) ? s.slice(1, -1).replace(/''/g, "'") : Number(s)));
}

export interface RegionSave { files: EditRequest[]; product: JsonEdit[]; label: string }

export function RegionPicker({ customer, map, mapPath, shapes, onSave, onMakeRepeat, onClose }: {
  customer: string; map: Obj; mapPath: JsonPath; shapes: { name: string; value: string; file: string }[];
  /** saves; the picker stays open, so a region is tried by saving it (Dali does not take a region's query in an
   * override: the database keys are refused there) and looking at the page */
  onSave: (s: RegionSave) => Promise<boolean>;
  /** turns a map drawing its towns at times side by side into a repeat, one copy per time */
  onMakeRepeat: () => void;
  onClose: () => void;
}) {
  useHelpTopic("press-region");
  const [sources, setSources] = useState<{ configured: boolean; sources: Source[] }>();
  const [sourceId, setSourceId] = useState<string>();
  const [areas, setAreas] = useState<Area[]>();
  const [problem, setProblem] = useState<string>();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [title, setTitle] = useState("");
  const [tolerance, setTolerance] = useState(DEFAULT_REGION_TOLERANCE);
  const [minarea, setMinarea] = useState(0);
  const [fit, setFit] = useState<AreaFit>();
  const [regionFiles, setRegionFiles] = useState<RegionFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [scale, setScale] = useState(100);
  const sideBySide = sideBySideTimes(map);
  const qid = typeof map.qid === "string" ? map.qid : undefined;
  const width = typeof map.width === "number" ? map.width : 0, height = typeof map.height === "number" ? map.height : 0;
  const current = isObj(map.background) && typeof map.background.map === "string" ? /^json:shapes\/(region-[^/]+)\.json$/.exec(map.background.map)?.[1] : undefined;

  // the sources, the customer's region files (the current one, the shared simplification)
  useEffect(() => {
    let live = true;
    api<{ configured: boolean; sources: Source[] }>("/api/press/region-sources").then((s) => {
      if (!live || !s) return;
      setSources(s);
      if (!s.configured) setProblem("No GIS database: start Slayer with --gis user@host:port/database");
    }, (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    const mine = shapes.filter((s) => s.name.startsWith(PREFIX));
    void Promise.all(mine.map((s) => api<FileDto>("/api/file", { file: s.file }).then((d) => {
      let value: JsonValue | undefined;
      try { value = d?.text ? JSON.parse(d.text) as JsonValue : undefined; } catch { value = undefined; }
      return isObj(value) && d?.hash ? { file: s.file, name: s.name, hash: d.hash, value } : undefined;
    }, () => undefined))).then((files) => {
      if (!live) return;
      const ok = files.filter((f): f is RegionFile => f !== undefined);
      setRegionFiles(ok);
      const mineNow = ok.find((f) => f.name === current);
      const base = mineNow ?? ok[0];
      // the shared simplification: the current region's, else the customer's most common
      const counts = new Map<number, number>();
      for (const f of ok) if (typeof f.value.tolerance === "number") counts.set(f.value.tolerance, (counts.get(f.value.tolerance) ?? 0) + 1);
      const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      setTolerance(typeof base?.value.tolerance === "number" && mineNow ? base.value.tolerance : common ?? DEFAULT_REGION_TOLERANCE);
      if (typeof base?.value.minarea === "number") setMinarea(base.value.minarea);
      if (mineNow) {
        setChosen(new Set(keysOf(mineNow.value.where).map(String)));
        setTitle(mineNow.name.slice(PREFIX.length));
      }
    });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const source = sources?.sources.find((s) => s.id === sourceId) ?? sources?.sources[0];
  useEffect(() => {
    if (!source || !sources?.configured) return;
    let live = true;
    api<{ areas: Area[] }>("/api/press/regions", { source: source.id }).then((r) => { if (live && r) setAreas(r.areas); },
      (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [source?.id, sources?.configured]); // eslint-disable-line react-hooks/exhaustive-deps

  const keys = useMemo(() => (areas ?? []).filter((a) => chosen.has(String(a.key))).map((a) => a.key), [areas, chosen]);
  const where = source && keys.length ? `${source.key} IN (${keys.map((k) => (typeof k === "number" ? String(k) : `'${k.replace(/'/g, "''")}'`)).join(", ")})` : undefined;
  const spec: Obj | undefined = source && where ? { schema: source.schema, table: source.table, where, tolerance, ...(minarea > 0 ? { minarea } : {}), coverage: true } : undefined;

  // the area: fitted to the hand-placed towns, else the region's extent (after the choice settles)
  const towns = (Array.isArray(map.towns) ? map.towns : []).flatMap((t) => {
    if (!isObj(t) || !isObj(t.place) || typeof t.place.x !== "number" || typeof t.place.y !== "number" || typeof t.longitude !== "number" || typeof t.latitude !== "number") return [];
    return [{ longitude: t.longitude, latitude: t.latitude, x: t.place.x, y: t.place.y }];
  });
  // with a shift: the block's new x, y and the towns' places moved back (they stay where they are on the page)
  const moved = (f: AreaFit | undefined): { x: number; y: number; towns: [number, Obj][] } | undefined => {
    if (!f?.shift) return undefined;
    const { dx, dy } = f.shift;
    const placed = (Array.isArray(map.towns) ? map.towns : []).flatMap((t, i): [number, Obj][] =>
      isObj(t) && isObj(t.place) && typeof t.place.x === "number" && typeof t.place.y === "number" ? [[i, { ...t.place, x: t.place.x - dx, y: t.place.y - dy }]] : []);
    return { x: (typeof map.x === "number" ? map.x : 0) + dx, y: (typeof map.y === "number" ? map.y : 0) + dy, towns: placed };
  };
  // with hand-placed towns the block is the region's: its size and corner are worked out again on every fit
  const seq = useRef(0);
  useEffect(() => {
    if (!source || keys.length === 0) { setFit(undefined); return; }
    const n = ++seq.current;
    const timer = setTimeout(() => {
      void post<AreaFit | { error: string }>("/api/press/region-area", { source: source.id, keys, ...(towns.length >= 2 ? { width: 0, height: 0 } : { width, height }), towns, ...(scale !== 100 ? { scale: scale / 100 } : {}) }).then((r) => {
        if (n !== seq.current) return;
        if (r.status === 200) { setFit(r.body as AreaFit); setProblem(undefined); } else setProblem((r.body as { error?: string }).error ?? `The area could not be fitted (${r.status})`);
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [source?.id, keys.join(","), scale]); // eslint-disable-line react-hooks/exhaustive-deps

  const name = fileName(title);
  const save = async () => {
    if (!spec || !fit || name === PREFIX) return;
    const file = `dali/customers/${customer}/layers/shapes/${name}.json`, ref = `json:shapes/${name}.json`;
    const existing = regionFiles.find((f) => f.name === name);
    const files: EditRequest[] = [existing
      ? { file, baseHash: existing.hash, json: Object.entries(spec).map(([k, v]) => ({ op: "set", path: [k], value: v } as JsonEdit)) }
      : { file, baseHash: "", create: `${JSON.stringify(spec, null, 2)}\n`, json: [] }];
    const others = (Array.isArray(map.overlay) ? map.overlay : []).filter((o) => !(isObj(o) && typeof o.map === "string" && o.map.startsWith(`json:shapes/${PREFIX}`)));
    const product: JsonEdit[] = [
      ...(fit.size ? [{ op: "set", path: [...mapPath, "width"], value: fit.size.width } as JsonEdit, { op: "set", path: [...mapPath, "height"], value: fit.size.height } as JsonEdit] : []),
      ...((): JsonEdit[] => {
        const mv = moved(fit);
        return mv ? [{ op: "set", path: [...mapPath, "x"], value: mv.x }, { op: "set", path: [...mapPath, "y"], value: mv.y },
          ...mv.towns.map(([i, place]): JsonEdit => ({ op: "set", path: [...mapPath, "towns", i, "place"], value: place }))] : [];
      })(),
      { op: "set", path: [...mapPath, "area"], value: { projection: fit.projection } },
      { op: "set", path: [...mapPath, "background"], value: { map: ref, attributes: FILL } },
      { op: "set", path: [...mapPath, "overlay"], value: [{ map: ref, attributes: LINES }, ...others] },
      { op: "set", path: [...mapPath, "inside"], value: ref },
    ];
    setBusy(true);
    try {
      if (!(await onSave({ files, product, label: `Region ${name}` }))) return;
      setSaved(true);
      // the file as saved: the next save edits it
      const d = await api<FileDto>("/api/file", { file }).catch(() => undefined);
      if (d?.hash) setRegionFiles((rf) => [...rf.filter((f) => f.file !== file), { file, name, hash: d.hash!, value: spec }]);
    } finally { setBusy(false); }
  };
  const applyAll = async () => {
    const files: EditRequest[] = regionFiles.map((f) => ({ file: f.file, baseHash: f.hash, json: [{ op: "set", path: ["tolerance"], value: tolerance }, { op: "set", path: ["minarea"], value: minarea }] }));
    if (files.length === 0) return;
    setBusy(true);
    try { await onSave({ files, product: [], label: "Simplification of all regional maps" }); } finally { setBusy(false); }
  };

  const toggle = (ks: (number | string)[], on: boolean) => setChosen((c) => { const n = new Set(c); for (const k of ks) (on ? n.add(String(k)) : n.delete(String(k))); return n; });
  const shown = (areas ?? []).filter((a) => search.trim() === "" || a.name.toLowerCase().includes(search.trim().toLowerCase()));
  const groups = [...new Set(shown.map((a) => a.group))];

  return (
    <div className="dialog press-region" role="dialog" aria-label="Region">
      <h3>Region of {qid ?? "the map"}</h3>
      {problem && <p className="error" role="alert">{problem}</p>}
      {sources && sources.sources.length > 1 && <label>Areas from <select aria-label="Region source" value={source?.id} onChange={(e) => { setSourceId(e.target.value); setChosen(new Set()); }}>
        {sources.sources.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label>}
      <div className="press-region-row">
        <label>Region name <input aria-label="Region name" value={title} placeholder="Ylä-Savo" onChange={(e) => setTitle(e.target.value)} /></label>
        <span className="note">{name !== PREFIX ? `layers/shapes/${name}.json` : ""}</span>
      </div>
      <div className="press-region-row">
        <label>Simplification (px) <input aria-label="Simplification (px)" type="number" min={0} max={40} step={0.5} value={tolerance} onChange={(e) => setTolerance(Number(e.target.value))} /></label>
        <input type="range" aria-label="Simplification slider" min={0} max={20} step={0.5} value={tolerance} onChange={(e) => setTolerance(Number(e.target.value))} />
        <label>Smallest island (km²) <input aria-label="Smallest island (km²)" type="number" min={0} step={1} value={minarea} onChange={(e) => setMinarea(Number(e.target.value))} /></label>
        <button disabled={busy || regionFiles.length === 0} title="Gives every regional map of the customer this simplification and smallest island" onClick={() => { void applyAll(); }}>Apply to all regional maps</button>
      </div>
      {sideBySide > 0 && <p className="warning">
        {qid ?? "The map"} draws its towns at {sideBySide} times side by side in one block: a region would be drawn once and cut the others.
        Make it a repeat first, one copy per time (the towns stay where they are). <button onClick={onMakeRepeat}>Make a repeat</button>
      </p>}
      <div className="press-region-row">
        <label title="Shrinks or grows the region about its towns' centre; the towns stay where they are">Scale (%) <input aria-label="Scale (%)" type="number" min={50} max={200} step={1} value={scale}
          onChange={(e) => { const v = Number(e.target.value); if (v >= 50 && v <= 200) setScale(v); }} /></label>
      </div>
      {fit && <p className="note">
        {fit.residual !== undefined && `Fitted to the towns: towns within ${Math.round(fit.residual * 10) / 10} of their places. `}
        {fit.size && `Map size ${fit.size.width} × ${fit.size.height}. `}
        {fit.note}
        {fit.missing.length > 0 && ` Not in the table: ${fit.missing.join(", ")}.`}
      </p>}
      <input type="search" aria-label="Search areas" placeholder="Search areas" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="press-region-areas">
        {groups.map((g) => {
          const inG = shown.filter((a) => a.group === g);
          const all = inG.every((a) => chosen.has(String(a.key)));
          return (
            <fieldset key={g} aria-label={g}>
              <legend><input type="checkbox" aria-label={`All of ${g}`} checked={all} onChange={(e) => toggle(inG.map((a) => a.key), e.target.checked)} />{g}</legend>
              {inG.map((a) => <label key={String(a.key)}><input type="checkbox" aria-label={a.name} checked={chosen.has(String(a.key))} onChange={(e) => toggle([a.key], e.target.checked)} /> {a.name}</label>)}
            </fieldset>
          );
        })}
      </div>
      <p className="press-region-buttons">
        <button disabled={busy || !spec || !fit || name === PREFIX || sideBySide > 0} onClick={() => { void save(); }}>Save region</button>
        <button onClick={onClose}>{saved ? "Close" : "Cancel"}</button>
        {keys.length > 0 && <span className="note"> {keys.length} chosen</span>}
        {saved && <span className="note"> Saved: the page shows it in about 10 s; change and save again to compare (Undo takes it back).</span>}
      </p>
    </div>
  );
}
