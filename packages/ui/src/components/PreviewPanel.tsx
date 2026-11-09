// The preview (spec §6): the product's map and legend rendered by the SmartMet Server through the
// editor's proxy, refreshed after saves, with a before/after toggle and the server-side resolution
// compared with the editor's ("As the server sees it").
import { createContext, useEffect, useMemo, useRef, useState } from "react";
import type { NoServerDto, PreviewCnfDto, PreviewErrorDto, PreviewOptionsDto } from "@smartmet-layer-editor/server/dto";
import { getBlob, getJson } from "../api";
import { lineDiff, type DiffRow } from "../edit/session";

/** The element the right-hand preview column renders into; null while the column is collapsed. */
export const PreviewHost = createContext<HTMLElement | null>(null);

/** Bumped (seq) after a save of the product or of a file it uses; slow: CSS or Dali, ~12 s to reach the server. */
export interface PreviewRefresh { seq: number; slow: boolean }

export const DEBOUNCE_MS = 1000;
export const SLOW_MS = 12_000;

type Stage = 1 | 2 | 3 | 4;
interface Problem { text: string; hint?: string }

const ENGINE_TROUBLE = /Unknown producer|relation\s+"?[\w.]+"?\s+does not exist|no such table|table\s+\S+\s+(does not exist|not found|is missing)|missing table/i;
const ENGINE_HINT = "The server may lack a producer or database this product needs. The managed server uses the FMI test engine configuration: give your own engine configurations with --smartmet-engines <dir>, or use --smartmet <url>.";

/** The message of a failed preview request: the server's text verbatim, with a hint for engine trouble. */
export function problemOf(f: { status: number; body: unknown }): Problem {
  // One of NoServerDto, PreviewErrorDto or a 400/404 { error: message }.
  const b = f.body as { error?: string; status?: NoServerDto["status"] | PreviewErrorDto["status"]; text?: string } | undefined;
  if (f.status === 503 && b?.error === "no-server") {
    const reason = typeof b.status === "object" ? b.status.reason : undefined;
    return { text: `No SmartMet Server to render on${reason ? `: ${reason}` : ""}` };
  }
  if (b?.error === "server" && typeof b.text === "string") {
    const text = b.text !== "" ? b.text : b.status === 0 ? "The SmartMet Server did not answer" : `The SmartMet Server answered ${b.status}`;
    return ENGINE_TROUBLE.test(text) ? { text, hint: ENGINE_HINT } : { text };
  }
  if (typeof b?.error === "string") return { text: b.error };
  return { text: `Request failed (${f.status})` };
}

/** Changed rows with up to `context` unchanged lines around them; null marks skipped lines. */
function hunks(rows: DiffRow[], context = 3): (DiffRow | null)[] {
  const keep = new Array<boolean>(rows.length).fill(false);
  rows.forEach((r, i) => { if (r.kind !== "same") for (let k = Math.max(0, i - context); k <= Math.min(rows.length - 1, i + context); k++) keep[k] = true; });
  const out: (DiffRow | null)[] = [];
  rows.forEach((r, i) => { if (keep[i]) out.push(r); else if (out.length === 0 || out[out.length - 1] !== null) out.push(null); });
  return out;
}

const pretty = (v: unknown) => JSON.stringify(v, null, 2) ?? "null";

/** A blob: URL for an image; revoked when no longer shown (see PreviewPanel). */
interface Shot { url: string; time?: string }

export function PreviewPanel({ product, root, variant, refresh }: { product: string; root: "wms" | "dali"; variant?: string; refresh: PreviewRefresh }) {
  const [options, setOptions] = useState<PreviewOptionsDto>();
  const [optionsProblem, setOptionsProblem] = useState<Problem>();
  const [noServer, setNoServer] = useState(false);
  const [settled, setSettled] = useState(false); // options answered (or failed): the map may load
  const [time, setTime] = useState("");
  const [manual, setManual] = useState(""); // the manual time field's text, applied on Enter or blur
  const [elevation, setElevation] = useState("");
  const [style, setStyle] = useState("");
  const [format, setFormat] = useState<"png" | "svg">("png");
  const [size, setSize] = useState({ width: "", height: "" });
  const [tick, setTick] = useState(0); // bumped to re-render after a save
  const [slowHint, setSlowHint] = useState(false);
  const [tab, setTab] = useState<"map" | "cnf">("map");

  const [current, setCurrent] = useState<Shot>();
  const [before, setBefore] = useState<Shot>();
  const [showBefore, setShowBefore] = useState(false);
  const [mapProblem, setMapProblem] = useState<Problem>();
  const [loading, setLoading] = useState(false);
  const [legend, setLegend] = useState<string>();

  // Blob URLs: every URL created is revoked once it is neither the current nor the before image.
  const shots = useRef<{ current?: string; before?: string; legend?: string }>({});
  const release = (url: string | undefined) => {
    const s = shots.current;
    if (url && url !== s.current && url !== s.before && url !== s.legend) URL.revokeObjectURL(url);
  };
  useEffect(() => () => {
    const s = shots.current;
    new Set([s.current, s.before, s.legend]).forEach((u) => { if (u) URL.revokeObjectURL(u); });
    shots.current = {};
  }, []);

  // A new product or variant: a new edit session.
  useEffect(() => {
    let live = true;
    setOptions(undefined); setOptionsProblem(undefined); setNoServer(false); setSettled(false);
    setTime(""); setManual(""); setElevation(""); setStyle(""); setShowBefore(false); setMapProblem(undefined);
    const s = shots.current;
    const old = [s.current, s.before];
    shots.current = { ...(s.legend ? { legend: s.legend } : {}) };
    old.forEach(release);
    setCurrent(undefined); setBefore(undefined);
    getJson<PreviewOptionsDto>("/api/preview/options", { product, ...(variant ? { variant } : {}) }).then((r) => {
      if (!live) return;
      if (r.ok) {
        setOptions(r.value);
        const t = r.value.defaultTime ?? r.value.times?.[r.value.times.length - 1];
        if (t) setTime(t);
        if (r.value.elevations?.length) setElevation(String(r.value.elevations[0]));
      } else {
        setOptionsProblem(problemOf(r));
        if (r.status === 503) setNoServer(true);
      }
      setSettled(true);
    }, (e: unknown) => { if (live) { setOptionsProblem({ text: e instanceof Error ? e.message : String(e) }); setSettled(true); } });
    return () => { live = false; };
  }, [product, variant]); // eslint-disable-line react-hooks/exhaustive-deps

  const params = useMemo(() => {
    const p: Record<string, string> = { product, format };
    if (variant) p.variant = variant;
    if (style) p.style = style;
    if (time) p.time = time;
    if (elevation) p.elevation = elevation;
    if (options?.sizeControls) {
      if (size.width) p.width = size.width;
      if (size.height) p.height = size.height;
    }
    return p;
  }, [product, variant, style, time, elevation, format, size, options]);

  // The map.
  useEffect(() => {
    if (!settled || noServer) return;
    let live = true;
    setLoading(true);
    getBlob("/api/preview/map", params).then((r) => {
      if (!live) return;
      setLoading(false);
      if (!r.ok) { setMapProblem(problemOf(r)); return; }
      setMapProblem(undefined);
      const url = URL.createObjectURL(r.value);
      const shot: Shot = { url, ...(time ? { time } : {}) };
      const s = shots.current;
      const old = s.current;
      s.current = url;
      if (!s.before) { s.before = url; setBefore(shot); }
      release(old);
      setCurrent(shot);
    }, (e: unknown) => { if (live) { setLoading(false); setMapProblem({ text: e instanceof Error ? e.message : String(e) }); } });
    return () => { live = false; };
  }, [params, settled, noServer, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  // The legend (WMS only; a 404 means the layer has none).
  const isWms = root === "wms";
  useEffect(() => {
    if (!settled || noServer || !isWms) return;
    let live = true;
    const q: Record<string, string> = { product, ...(variant ? { variant } : {}), ...(style ? { style } : {}) };
    getBlob("/api/preview/legend", q).then((r) => {
      if (!live) return;
      const old = shots.current.legend;
      shots.current.legend = r.ok ? URL.createObjectURL(r.value) : undefined;
      release(old);
      setLegend(shots.current.legend);
    }, () => { /* the map shows the server's trouble */ });
    return () => { live = false; };
  }, [product, variant, style, settled, noServer, isWms, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Saves: one refresh 1 s after the last; CSS and Dali files also a second one at 12 s.
  const timers = useRef<{ debounce?: ReturnType<typeof setTimeout>; slow?: ReturnType<typeof setTimeout> }>({});
  const lastSeq = useRef(refresh.seq);
  useEffect(() => {
    if (refresh.seq === lastSeq.current) return;
    lastSeq.current = refresh.seq;
    const t = timers.current;
    clearTimeout(t.debounce);
    t.debounce = setTimeout(() => setTick((n) => n + 1), DEBOUNCE_MS);
    if (refresh.slow) {
      clearTimeout(t.slow);
      setSlowHint(true);
      t.slow = setTimeout(() => { setSlowHint(false); setTick((n) => n + 1); }, SLOW_MS);
    }
  }, [refresh]);
  useEffect(() => () => { clearTimeout(timers.current.debounce); clearTimeout(timers.current.slow); }, []);

  const applyManual = () => setTime(manual.trim());
  const shown = showBefore && before ? before : current;
  const canCompare = before !== undefined && current !== undefined && before.url !== current.url;

  return (
    <div className="preview">
      <div className="preview-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "map"} onClick={() => setTab("map")}>Map</button>
        <button role="tab" aria-selected={tab === "cnf"} onClick={() => setTab("cnf")}>As the server sees it</button>
      </div>
      {optionsProblem && <ProblemText problem={optionsProblem} />}
      {tab === "map" && !noServer && (
        <>
          <div className="preview-controls">
            {options?.times?.length ? (
              <label>Time <select aria-label="Time" value={time} onChange={(e) => setTime(e.target.value)}>
                {options.times.map((t) => <option key={t} value={t}>{t}</option>)}
              </select></label>
            ) : (
              <label>Time <input aria-label="Time" placeholder="2008-08-05T12:00:00Z" value={manual} size={20}
                onChange={(e) => setManual(e.target.value)} onBlur={applyManual}
                onKeyDown={(e) => { if (e.key === "Enter") applyManual(); }} /></label>
            )}
            {options?.elevations?.length ? (
              <label>Level <select aria-label="Level" value={elevation} onChange={(e) => setElevation(e.target.value)}>
                {options.elevations.map((v) => <option key={v} value={String(v)}>{v}</option>)}
              </select></label>
            ) : null}
            {options?.styles?.length ? (
              <label>Style <select aria-label="Style" value={style} onChange={(e) => setStyle(e.target.value)}>
                <option value="">(server default)</option>
                {options.styles.map((s) => <option key={s.name} value={s.name}>{s.title ? `${s.name}: ${s.title}` : s.name}</option>)}
              </select></label>
            ) : null}
            <span className="toggle">
              <button aria-pressed={format === "png"} onClick={() => setFormat("png")}>PNG</button>
              <button aria-pressed={format === "svg"} onClick={() => setFormat("svg")}>SVG</button>
            </span>
            {options?.sizeControls && <SizeControls size={size} onSize={setSize} />}
            <span className="toggle">
              <button aria-pressed={!showBefore} disabled={!canCompare} onClick={() => setShowBefore(false)}>After</button>
              <button aria-pressed={showBefore && canCompare} disabled={!canCompare} title="The first image of this preview session"
                onClick={() => setShowBefore(true)}>Before</button>
            </span>
            <button onClick={() => setTick((n) => n + 1)}>Reload</button>
          </div>
          {options?.note && <p className="note">{options.note}</p>}
          {slowHint && <p className="note" role="status">CSS and Dali files reach the server a little later: the map may still show the old version for ~10 s; it refreshes again automatically.</p>}
          {mapProblem && <ProblemText problem={mapProblem} />}
          {loading && !shown && <p className="note">Rendering…</p>}
          <div className="preview-images">
            {shown && <img className="preview-map" alt="Map preview" src={shown.url} />}
            {legend && <img className="preview-legend" alt="Legend" src={legend} />}
          </div>
          {showBefore && canCompare && <p className="note">Before{before!.time ? ` (time ${before!.time})` : ""}</p>}
        </>
      )}
      {tab === "cnf" && !noServer && <CnfView product={product} variant={variant} stages={options?.stages} tick={tick} />}
    </div>
  );
}

function ProblemText({ problem }: { problem: Problem }) {
  return (
    <div role="alert">
      <pre className="error preview-error">{problem.text}</pre>
      {problem.hint && <p className="note">{problem.hint}</p>}
    </div>
  );
}

function SizeControls({ size, onSize }: { size: { width: string; height: string }; onSize: (s: { width: string; height: string }) => void }) {
  const [w, setW] = useState(size.width), [h, setH] = useState(size.height);
  const apply = () => { if (w !== size.width || h !== size.height) onSize({ width: w, height: h }); };
  const field = (label: string, v: string, set: (s: string) => void, ph: string) => (
    <input aria-label={label} type="number" min={1} max={4096} placeholder={ph} value={v} className="preview-size"
      onChange={(e) => set(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === "Enter") apply(); }} />
  );
  return <label>Size {field("Width", w, setW, "800")} × {field("Height", h, setH, "600")}</label>;
}

const VARIANT_STAGES = "A layer of a product with variants compares only at stage 4: the server applies the variant at every stage, the editor only on the resolved layer.";
const STAGE_TITLES: Record<Stage, string> = { 1: "parsed", 2: "query-string references", 3: "includes", 4: "ref: paths" };

function CnfView({ product, variant, stages, tick }: { product: string; variant?: string; stages?: Stage[]; tick: number }) {
  const allowed = stages ?? [1, 2, 3, 4];
  const [stage, setStage] = useState<Stage>(4);
  const [reload, setReload] = useState(0);
  const [cnf, setCnf] = useState<PreviewCnfDto>();
  const [problem, setProblem] = useState<Problem>();
  const at: Stage = allowed.includes(stage) ? stage : 4;
  useEffect(() => {
    let live = true;
    setProblem(undefined);
    getJson<PreviewCnfDto>("/api/preview/cnf", { product, ...(variant ? { variant } : {}), stage: String(at) }).then((r) => {
      if (!live) return;
      if (r.ok) setCnf(r.value); else { setCnf(undefined); setProblem(problemOf(r)); }
    }, (e: unknown) => { if (live) { setCnf(undefined); setProblem({ text: e instanceof Error ? e.message : String(e) }); } });
    return () => { live = false; };
  }, [product, variant, at, tick, reload]);
  const rows = useMemo(() => cnf && !cnf.equal ? hunks(lineDiff(pretty(cnf.server), pretty(cnf.core))) : undefined, [cnf]);
  return (
    <div className="cnf">
      <div className="preview-controls">
        <span>Stage</span>
        <span className="toggle">
          {([1, 2, 3, 4] as Stage[]).map((s) => (
            <button key={s} aria-pressed={at === s} disabled={!allowed.includes(s)} title={allowed.includes(s) ? STAGE_TITLES[s] : VARIANT_STAGES}
              onClick={() => setStage(s)}>{s}</button>
          ))}
        </span>
        <button onClick={() => setReload((n) => n + 1)}>Reload</button>
      </div>
      {allowed.length < 4 && <p className="note">{VARIANT_STAGES}</p>}
      {problem && <ProblemText problem={problem} />}
      {cnf?.notes?.map((n) => <p key={n} className="note">{n}</p>)}
      {cnf?.equal && <p>The server and the editor resolve stage {cnf.stage} identically.</p>}
      {rows && (
        <table className="diff">
          <thead><tr><th>Server</th><th>Editor</th></tr></thead>
          <tbody>{rows.map((r, i) => r === null
            ? <tr key={i} className="diff-skip"><td>…</td><td>…</td></tr>
            : <tr key={i} className={`diff-${r.kind}`}><td><pre>{r.left ?? ""}</pre></td><td><pre>{r.right ?? ""}</pre></td></tr>)}
          </tbody>
        </table>
      )}
    </div>
  );
}
