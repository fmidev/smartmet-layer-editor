// The preview (spec §6): the product's map and legend rendered by the SmartMet Server through the
// editor's proxy, refreshed after saves, with a before/after toggle and the server-side resolution
// compared with the editor's ("As the server sees it").
import { createContext, useEffect, useMemo, useRef, useState } from "react";
import type { JsonValue } from "@smartmet-layer-editor/core";
import type { NoServerDto, PreviewCnfDto, PreviewErrorDto, PreviewOptionsDto, SmartmetStatusDto } from "@smartmet-layer-editor/server/dto";
import { getBlob, getJson, getText } from "../api";
import { sanitizeSvg } from "../press/select";
import { lineDiff } from "../edit/session";
import type { ZoomLimits } from "@smartmet-layer-editor/core";
import { ZoomStrip, type ZoomRow } from "./ZoomStrip";
import { CapabilitiesView, type CapsMetaEditor } from "./CapabilitiesView";
import { FeatureInfo } from "./FeatureInfo";
import { CompareView } from "./CompareView";
import { fmtBbox, panBbox, parseBbox, zoomBbox, type Bbox } from "../preview/mapView";
import { DiffTable, hunks } from "./DiffView";
import { SuggestionsButton, SuggestionsPanel } from "./EditorSuggestions";
import { DisplayMap } from "./DisplayMap";
import { displayServerKey, loadDisplay, saveDisplay, type DisplayMode } from "../preview/display";

/**
 * The right-hand preview column: the element to render into, whether it is shown (a hidden panel stays
 * mounted, keeping its before image, and sends no requests), and the SmartMet Server's status.
 */
export interface PreviewSlot { host: HTMLElement | null; visible: boolean; server?: SmartmetStatusDto }
export const PreviewHost = createContext<PreviewSlot>({ host: null, visible: false });

/** Bumped (seq) after a save of the product or of a file it uses; slow: CSS or Dali, ~12 s to reach the server. */
export interface PreviewRefresh { seq: number; slow: boolean }

export const DEBOUNCE_MS = 1000;
export const SLOW_MS = 12_000;
/** Playback: how long each time is shown once its map has arrived. */
export const PLAY_MS = 800;

type Stage = 1 | 2 | 3 | 4;
interface Problem { text: string; hint?: string }

const ENGINE_TROUBLE = /Unknown producer|The requested layer is not supported|Failed to create WMS layer|relation\s+"?[\w.]+"?\s+does not exist|no such table|table\s+\S+\s+(does not exist|not found|is missing)|missing table/i;
const ENGINE_HINT = "The server may lack a producer or database this product needs (see the server's log). A server started by Slayer (--managed-smartmet) uses the FMI test engine configuration: give your own engine configurations with --smartmet-engines <dir>, or use your own server with --smartmet <url>.";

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

const pretty = (v: unknown) => JSON.stringify(v, null, 2) ?? "null";

const isObject = (v: JsonValue): v is { [k: string]: JsonValue } => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The server's side as the server compared it: xmargin and ymargin the WMS plugin adds from its default
 * margin are left out when the editor's side has none (the server's note says so). Done here, on the
 * returned value, rather than having the server return its compared copy.
 */
export function comparedServer(server: JsonValue, core: JsonValue): JsonValue {
  if (!isObject(server) || !isObject(core)) return server;
  const copy = { ...server };
  for (const k of ["xmargin", "ymargin"]) if (k in copy && !(k in core)) delete copy[k];
  return copy;
}

/** A blob: URL for an image and what it shows; revoked when no longer shown (see PreviewPanel). */
interface Shot { url: string; time?: string; style: string; format: "png" | "svg"; /** the EPSG:3857 box drawn (WMS) */ bbox?: Bbox }

const describe = (s: Shot) => `time ${s.time ?? "(server default)"}, style ${s.style || "(server default)"}, ${s.format.toUpperCase()}`;

export interface PreviewPanelProps {
  product: string;
  root: "wms" | "dali";
  variant?: string;
  refresh: PreviewRefresh;
  /** the SmartMet Server's status: a change (e.g. to ready) re-renders */
  server?: SmartmetStatusDto;
  /** hidden: no requests until shown again */
  paused?: boolean;
  /** the previewed style ("" the server's default), when the caller holds it (e.g. the Styles view selects it) */
  style?: string;
  onStyle?: (style: string) => void;
  /** WMS: a click on the map picks the layers under it, innermost first (their qids) */
  onPick?: (qids: string[]) => void;
  /** WMS: the layers and their zoom limits for the Zoom levels strip, and how to change them */
  zoom?: { rows: ZoomRow[]; onLimits?: (key: string, limits: ZoomLimits) => void };
  /** WMS: editing the product's title, abstract and keywords in the Capabilities tab */
  meta?: CapsMetaEditor;
}

export function PreviewPanel({ product, root, variant, refresh, server, paused = false, style: styleProp, onStyle, onPick, zoom, meta }: PreviewPanelProps) {
  const [options, setOptions] = useState<PreviewOptionsDto>();
  const [optionsProblem, setOptionsProblem] = useState<Problem>();
  const [noServer, setNoServer] = useState(false);
  const [round, setRound] = useState(0); // bumped by each options answer: the map and legend (re)load after it
  const [time, setTime] = useState("");
  const [manual, setManual] = useState(""); // the manual time field's text, applied on Enter or blur
  const [elevation, setElevation] = useState("");
  const [ownStyle, setOwnStyle] = useState("");
  const style = styleProp ?? ownStyle;
  const setStyle = onStyle ?? setOwnStyle;
  const [format, setFormat] = useState<"png" | "svg">("png");
  const [size, setSize] = useState({ width: "", height: "" });
  const [tick, setTick] = useState(0); // bumped to re-render: Reload, a save, the server's state
  const [reloads, setReloads] = useState(0); // bumped by Reload and the server's state only (not a save): the Display map's background and foreground
  // the product and variant whose options have answered: the Display map waits for them (no requests with the old time or settings)
  const sessionOf = `${product}\n${variant ?? ""}`;
  const [session, setSession] = useState<string>();
  const [slowHint, setSlowHint] = useState(false);
  const [tab, setTab] = useState<"map" | "cnf" | "caps">("map");
  // WMS: the box panned or zoomed to (EPSG:3857 "x1,y1,x2,y2"); empty: the product's own area
  const [view, setView] = useState("");
  // the drag or wheel zoom in progress, shown by moving and scaling the image until the new one arrives
  const [motion, setMotion] = useState<{ dx: number; dy: number; scale: number; ox: number; oy: number }>();
  const drag = useRef<{ x: number; y: number; id: number } | undefined>(undefined);
  const [showZoom, setShowZoom] = useState(false);
  // WMS: a click selects a layer (with onPick) or asks the values there (GetFeatureInfo)
  const [clickMode, setClickMode] = useState<"select" | "values">(onPick ? "select" : "values");
  const [probe, setProbe] = useState<{ i: number; j: number; fx: number; fy: number; bbox: string; w: number; h: number }>();
  const [playing, setPlaying] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [imgSize, setImgSize] = useState<{ w: number; h: number }>();
  // WMS: Image (one GetMap of the view) or Display (a tiled Leaflet map with a background and a foreground), kept per server
  const displayKey = displayServerKey(server);
  const [mode, setModeState] = useState<DisplayMode>(() => loadDisplay(displayKey).mode ?? "image");
  const setMode = (m: DisplayMode) => { setModeState(m); saveDisplay(displayKey, { mode: m }); };
  // the server's status arrives after the first render: its own choice then
  const modeKey = useRef(displayKey);
  useEffect(() => {
    if (modeKey.current === displayKey) return;
    modeKey.current = displayKey;
    setModeState(loadDisplay(displayKey).mode ?? "image");
  }, [displayKey]);
  const display = root === "wms" && mode === "display";
  // Display: the time whose frame the map shows (playback steps on from it)
  const [displayFrame, setDisplayFrame] = useState<string>();

  const [current, setCurrent] = useState<Shot>();
  const [before, setBefore] = useState<Shot>();
  const [showBefore, setShowBefore] = useState(false);
  const [mapProblem, setMapProblem] = useState<Problem>();
  const [loading, setLoading] = useState(false);
  const [legend, setLegend] = useState<string>();
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  // False from a product or variant change until its options answer: no map or legend with the old settings.
  const sessionReady = useRef(true);

  // Blob URLs: every URL created is revoked once it is neither the current, the before nor the legend image.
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
    setOptions(undefined); setOptionsProblem(undefined); setNoServer(false);
    sessionReady.current = false;
    setTime(""); setManual(""); setElevation(""); setOwnStyle(""); setShowBefore(false); setMapProblem(undefined); setView(""); setProbe(undefined); setPlaying(false);
    const s = shots.current;
    const old = [s.current, s.before];
    shots.current = { ...(s.legend ? { legend: s.legend } : {}) };
    old.forEach(release);
    setCurrent(undefined); setBefore(undefined);
  }, [product, variant]); // eslint-disable-line react-hooks/exhaustive-deps

  // The server's state changed (e.g. it became ready, or restarted): render again.
  const serverKey = `${server?.mode}/${server?.state}/${server?.pid ?? ""}`;
  const lastServer = useRef(serverKey);
  useEffect(() => {
    if (serverKey === lastServer.current) return;
    lastServer.current = serverKey;
    setTick((n) => n + 1);
    setReloads((n) => n + 1);
  }, [serverKey]);

  // The options: on open, Reload, every refresh and server change (cheap: the server caches its capabilities
  // 30 s), so a layer listed meanwhile replaces the manual time field. Nothing while hidden.
  useEffect(() => {
    if (paused) return;
    let live = true;
    const settle = () => { sessionReady.current = true; setSession(sessionOf); setRound((n) => n + 1); };
    getJson<PreviewOptionsDto>("/api/preview/options", { product, ...(variant ? { variant } : {}) }).then((r) => {
      if (!live) return;
      if (r.ok) {
        const o = r.value;
        setOptions(o); setOptionsProblem(undefined); setNoServer(false);
        if (o.times?.length) {
          const dflt = o.defaultTime ?? o.times[o.times.length - 1];
          setTime((t) => (t && o.times!.includes(t) ? t : dflt));
        }
        if (o.elevations?.length) setElevation((e) => (e && o.elevations!.includes(Number(e)) ? e : String(o.elevations![0])));
        else setElevation("");
      } else {
        setOptionsProblem(problemOf(r));
        setNoServer(r.status === 503);
      }
      settle();
    }, (e: unknown) => { if (live) { setOptionsProblem({ text: e instanceof Error ? e.message : String(e) }); settle(); } });
    return () => { live = false; };
  }, [product, variant, tick, paused]);

  const params = useMemo(() => {
    const p: Record<string, string> = { product, format };
    if (variant) p.variant = variant;
    if (style) p.style = style;
    if (time) p.time = time;
    if (elevation) p.elevation = elevation;
    if (root === "wms" && view) p.bbox = view;
    if (options?.sizeControls) {
      if (size.width) p.width = size.width;
      if (size.height) p.height = size.height;
    }
    return p;
  }, [product, variant, style, time, elevation, format, size, options, root, view]);

  // Display: what every tile of the layer is rendered with (its box, size and time are the map's).
  const displayParams = useMemo(() => {
    const p: Record<string, string> = { product };
    if (variant) p.variant = variant;
    if (style) p.style = style;
    if (elevation) p.elevation = elevation;
    return p;
  }, [product, variant, style, elevation]);

  // The map: after each options answer, and when a control changes.
  useEffect(() => {
    if (round === 0 || noServer || pausedRef.current || !sessionReady.current) return; // shown again or a new session: the options load, then this
    // the Display map renders its own tiles; one image is still made for Before (the first of the session)
    if (display && shots.current.before) return;
    let live = true;
    setLoading(true);
    const what = { ...(time ? { time } : {}), style, format };
    getBlob("/api/preview/map", params).then((r) => {
      if (!live) return;
      setLoading(false);
      if (!r.ok) { setMapProblem(problemOf(r)); return; }
      setMapProblem(undefined);
      const url = URL.createObjectURL(r.value);
      const drawn = parseBbox(r.headers?.get("x-bbox"));
      const shot: Shot = { url, ...what, ...(drawn ? { bbox: drawn } : {}) };
      setMotion(undefined);
      const s = shots.current;
      const old = s.current;
      s.current = url;
      if (!s.before) { s.before = url; setBefore(shot); }
      release(old);
      setCurrent(shot);
    }, (e: unknown) => { if (live) { setLoading(false); setMapProblem({ text: e instanceof Error ? e.message : String(e) }); } });
    return () => { live = false; };
  }, [params, round, noServer, display]); // eslint-disable-line react-hooks/exhaustive-deps

  // The legend (WMS only; a 404 means the layer has none).
  const isWms = root === "wms";
  useEffect(() => {
    if (round === 0 || noServer || !isWms || pausedRef.current || !sessionReady.current) return;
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
  }, [product, variant, style, round, noServer, isWms]); // eslint-disable-line react-hooks/exhaustive-deps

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
  // Pan and zoom (WMS): from the box the current image shows.
  const movable = root === "wms" && !showBefore && current?.bbox !== undefined;
  const zoomBy = (factor: number, fx = 0.5, fy = 0.5) => { if (current?.bbox) setView(fmtBbox(zoomBbox(current.bbox, factor, fx, fy))); };
  const onDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!movable || e.button !== 0) return;
    e.preventDefault();
    drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not supported */ }
  };
  const onMove = (e: React.PointerEvent<HTMLImageElement>) => {
    const d = drag.current;
    if (d) setMotion({ dx: e.clientX - d.x, dy: e.clientY - d.y, scale: 1, ox: 0, oy: 0 });
  };
  const onUp = (e: React.PointerEvent<HTMLImageElement>) => {
    const d = drag.current;
    drag.current = undefined;
    if (!d || !current?.bbox) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    const img = e.currentTarget;
    if (Math.hypot(dx, dy) < 3) {
      setMotion(undefined);
      if (clickMode === "values") probeAt(e.clientX, e.clientY, img);
      else void pickAt(e.clientX, e.clientY);
      return;
    }
    if (!img.clientWidth || !img.clientHeight) { setMotion(undefined); return; }
    setView(fmtBbox(panBbox(current.bbox, dx, dy, img.clientWidth, img.clientHeight)));
  };
  // A click in values mode: GetFeatureInfo at that pixel of the image as the server drew it.
  const probeAt = (x: number, y: number, img: HTMLImageElement) => {
    if (!current?.bbox) return;
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height || !img.naturalWidth || !img.naturalHeight) return;
    const fx = Math.min(Math.max((x - r.left) / r.width, 0), 0.9999), fy = Math.min(Math.max((y - r.top) / r.height, 0), 0.9999);
    setProbe({ i: Math.floor(fx * img.naturalWidth), j: Math.floor(fy * img.naturalHeight), fx, fy, bbox: fmtBbox(current.bbox), w: img.naturalWidth, h: img.naturalHeight });
  };
  // The point is a pixel of one box: a pan or zoom leaves it.
  const probeBox = current?.bbox ? fmtBbox(current.bbox) : undefined;
  useEffect(() => { setProbe((p) => (p && p.bbox !== probeBox ? undefined : p)); }, [probeBox]);

  // Playback: the next time once the map of this one is shown; stops at the last.
  useEffect(() => {
    if (!playing) return;
    const ts = options?.times ?? [];
    if (display ? displayFrame !== time : loading || current?.time !== time) return;
    const at = ts.indexOf(time);
    if (at < 0 || at >= ts.length - 1) { setPlaying(false); return; }
    const timer = setTimeout(() => setTime(ts[at + 1]!), PLAY_MS);
    return () => clearTimeout(timer);
  }, [playing, loading, current, time, options, display, displayFrame]);
  const step = (d: number) => {
    const ts = options?.times ?? [];
    const at = ts.indexOf(time);
    const k = Math.min(Math.max((at < 0 ? 0 : at) + d, 0), ts.length - 1);
    if (ts[k]) setTime(ts[k]!);
  };

  // Click-to-select: an invisible copy of the same view with the layers marked (data-qid) lies over the image; a
  // click hit-tests it and names the layers under the pointer, innermost first.
  const pickHost = useRef<HTMLDivElement>(null);
  const markedFor = useRef<string | undefined>(undefined);
  const [pickNote, setPickNote] = useState<string>();
  const pickAt = async (x: number, y: number) => {
    const host = pickHost.current;
    if (!onPick || !host || !current?.bbox) return;
    if (markedFor.current !== current.url) {
      const r = await getText("/api/preview/map", { ...params, format: "svg", qid: "1", bbox: fmtBbox(current.bbox) });
      if (!r.ok) { setPickNote("The layers could not be identified: the server did not mark them"); return; }
      const svg = sanitizeSvg(r.value);
      if (typeof svg === "string") { setPickNote(svg); return; }
      const w = parseFloat(svg.getAttribute("width") ?? ""), h = parseFloat(svg.getAttribute("height") ?? "");
      if (!svg.getAttribute("viewBox") && w > 0 && h > 0) svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      svg.setAttribute("width", "100%"); svg.setAttribute("height", "100%"); svg.setAttribute("preserveAspectRatio", "none");
      host.replaceChildren(document.importNode(svg, true));
      markedFor.current = current.url;
    }
    host.style.pointerEvents = "auto";
    let els: Element[] = [];
    try { els = typeof document.elementsFromPoint === "function" ? document.elementsFromPoint(x, y) : []; } finally { host.style.pointerEvents = ""; }
    const hit = els.find((el) => host.contains(el) && el.closest("[data-qid]"));
    const chain: string[] = [];
    for (let el = hit?.closest("[data-qid]") ?? null; el && host.contains(el); el = el.parentElement?.closest("[data-qid]") ?? null) chain.push(el.getAttribute("data-qid")!);
    if (chain.length === 0) { setPickNote("No layer with a qid here: give the layer a qid to select it from the map"); return; }
    setPickNote(`Selected ${chain[0]}${chain.length > 1 ? ` (in ${chain.slice(1).join(" › ")})` : ""}`);
    onPick(chain);
  };

  // The wheel zooms about the pointer; the notches of one gesture are one request.
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const wheel = useRef<{ factor: number; fx: number; fy: number; timer?: ReturnType<typeof setTimeout> }>({ factor: 1, fx: 0.5, fy: 0.5 });
  const zoomRef = useRef(zoomBy);
  zoomRef.current = zoomBy;
  useEffect(() => {
    if (!imgEl || !movable) return;
    const on = (e: WheelEvent) => {
      e.preventDefault();
      const w = wheel.current;
      const box = imgEl.getBoundingClientRect();
      if (w.factor === 1) { w.fx = box.width ? (e.clientX - box.left) / box.width : 0.5; w.fy = box.height ? (e.clientY - box.top) / box.height : 0.5; }
      w.factor *= e.deltaY < 0 ? 1.25 : 0.8;
      setMotion({ dx: 0, dy: 0, scale: w.factor, ox: w.fx * 100, oy: w.fy * 100 });
      clearTimeout(w.timer);
      w.timer = setTimeout(() => { const f = w.factor; w.factor = 1; zoomRef.current(f, w.fx, w.fy); }, 300);
    };
    imgEl.addEventListener("wheel", on, { passive: false });
    return () => { imgEl.removeEventListener("wheel", on); clearTimeout(wheel.current.timer); wheel.current.factor = 1; };
  }, [imgEl, movable]);
  const canCompare = before !== undefined && current !== undefined && before.url !== current.url;
  const starting = noServer && server?.state === "starting";
  const differs = canCompare && describe(before) !== describe(current);

  return (
    <div className="preview">
      <div className="preview-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "map"} onClick={() => setTab("map")}>Map</button>
        <button role="tab" aria-selected={tab === "cnf"} onClick={() => setTab("cnf")}>As the server sees it</button>
        {root === "wms" && <button role="tab" aria-selected={tab === "caps"} title="The layer as GetCapabilities advertises it to clients, with checks" onClick={() => setTab("caps")}>Capabilities</button>}
        <button className="preview-reload" onClick={() => { setTick((n) => n + 1); setReloads((n) => n + 1); }}>Reload</button>
        <SuggestionsButton />
      </div>
      <SuggestionsPanel />
      {starting ? <p className="note" role="status">SmartMet Server is starting…</p> : optionsProblem && <ProblemText problem={optionsProblem} />}
      {tab === "map" && !noServer && (
        <>
          <div className="preview-controls">
            {root === "wms" && <span className="toggle" role="group" aria-label="Preview mode">
              <button aria-pressed={!display} title="One map image of the view: values, before and after, compare, zoom levels" onClick={() => setMode("image")}>Image</button>
              <button aria-pressed={display} title="The layer as a display application shows it: a tiled map to pan and zoom, animated, with a background and a foreground" onClick={() => setMode("display")}>Display</button>
            </span>}
            {options?.times?.length ? (
              <label>Time <select aria-label="Time" value={time} onChange={(e) => setTime(e.target.value)}>
                {options.times.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>{options.times.length > 1 && <span className="toggle">
                <button aria-label="Previous time" title="Previous time" disabled={playing || options.times.indexOf(time) <= 0} onClick={() => step(-1)}>‹</button>
                <button aria-label={playing ? "Pause" : "Play"} aria-pressed={playing} title={playing ? "Stop at this time" : "Step through the times from this one (each once its map is shown)"}
                  onClick={() => { if (!playing && options.times!.indexOf(time) >= options.times!.length - 1) setTime(options.times![0]!); setPlaying((p) => !p); }}>{playing ? "❚❚" : "▶"}</button>
                <button aria-label="Next time" title="Next time" disabled={playing || options.times.indexOf(time) >= options.times.length - 1} onClick={() => step(1)}>›</button>
              </span>}</label>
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
            {options?.styles?.length || style ? (
              <label>Style <select aria-label="Style" value={style} onChange={(e) => setStyle(e.target.value)}>
                <option value="">(server default)</option>
                {style && !options?.styles?.some((s) => s.name === style) && <option value={style}>{style}</option>}
                {options?.styles?.map((s) => <option key={s.name} value={s.name}>{s.title ? `${s.name}: ${s.title}` : s.name}</option>)}
              </select></label>
            ) : null}
            {!display && <><span className="toggle">
              <button aria-pressed={format === "png"} onClick={() => setFormat("png")}>PNG</button>
              <button aria-pressed={format === "svg"} onClick={() => setFormat("svg")}>SVG</button>
            </span>
            {options?.sizeControls && <SizeControls size={size} onSize={setSize} />}</>}
            {root === "wms" && !display && <span className="toggle">
              <button aria-label="Zoom in" title="Zoom in (or the mouse wheel over the map)" disabled={!movable} onClick={() => zoomBy(2)}>+</button>
              <button aria-label="Zoom out" title="Zoom out" disabled={!movable} onClick={() => zoomBy(0.5)}>−</button>
              {view && <button title="Back to the product's own area" onClick={() => setView("")}>Reset view</button>}
              {onPick && <button aria-pressed={clickMode === "values"} title={clickMode === "values" ? "A click on the map shows the values there (GetFeatureInfo); press again to select layers by clicking" : "A click on the map selects a layer; press to show the values at the point clicked instead (GetFeatureInfo)"}
                onClick={() => setClickMode((m) => (m === "values" ? "select" : "values"))}>Values</button>}
              {options?.compare && <button aria-pressed={comparing} title={`The same view rendered on ${options.compare} (--compare), side by side, with the pixels that differ`}
                onClick={() => setComparing((c) => !c)}>Compare</button>}
              {zoom && <button aria-pressed={showZoom} title="The map at five scales around this view, and which layers are drawn at each (minresolution, maxresolution)"
                onClick={() => setShowZoom((z) => !z)}>Zoom levels</button>}
            </span>}
            {!display && <span className="toggle">
              <button aria-pressed={!showBefore} disabled={!canCompare} onClick={() => setShowBefore(false)}>After</button>
              <button aria-pressed={showBefore && canCompare} disabled={!canCompare} title="The first image of this preview session"
                onClick={() => setShowBefore(true)}>Before</button>
            </span>}
          </div>
          {options?.note && <p className="note">{options.note}</p>}
          {slowHint && <p className="note" role="status">CSS and Dali files reach the server a little later: the map may still show the old version for ~10 s; it refreshes again automatically.</p>}
          {mapProblem && <ProblemText problem={mapProblem} />}
          {!display && pickNote && <p className="note" role="status">{pickNote}</p>}
          {display && round > 0 && session === sessionOf && !paused && <DisplayMap key={sessionOf} reload={reloads} params={displayParams} time={time} times={options?.times ?? []} {...(options?.area ? { area: options.area } : {})}
            refresh={round} server={displayKey} onFrame={setDisplayFrame} problemText={(f) => problemOf(f).text} />}
          {display && legend && <img className="preview-legend" alt="Legend" src={legend} />}
          {!display && loading && !shown && <p className="note">Rendering…</p>}
          {!display && <div className="preview-images">
            {shown && <span className="preview-map-wrap"><img ref={setImgEl} className={movable ? "preview-map movable" : "preview-map"} alt="Map preview" src={shown.url} draggable={false}
              onLoad={(e) => { const i = e.currentTarget; setImgSize({ w: i.naturalWidth, h: i.naturalHeight }); }}
              {...(movable ? { title: clickMode === "select" && onPick ? "Drag to pan, wheel to zoom, click to select a layer" : "Drag to pan, wheel to zoom, click for the values there" } : {})}
              style={motion ? { transform: `translate(${motion.dx}px, ${motion.dy}px) scale(${motion.scale})`, transformOrigin: `${motion.ox}% ${motion.oy}%` } : undefined}
              onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { drag.current = undefined; setMotion(undefined); }} />
              {onPick && root === "wms" && <div ref={pickHost} className="preview-pick" aria-hidden="true" />}
              {probe && !showBefore && <span className="info-marker" style={{ left: `${probe.fx * 100}%`, top: `${probe.fy * 100}%` }} aria-hidden="true" />}</span>}
            {legend && <img className="preview-legend" alt="Legend" src={legend} />}
          </div>}
          {probe && root === "wms" && !display && (
            <FeatureInfo params={Object.fromEntries(Object.entries(params).filter(([k]) => !["bbox", "time", "width", "height", "format"].includes(k)))}
              bbox={probe.bbox} width={probe.w} height={probe.h} point={{ i: probe.i, j: probe.j }} time={time} times={options?.times ?? []} onClose={() => setProbe(undefined)} />
          )}
          {!display && comparing && options?.compare && current?.bbox && imgSize && (
            <CompareView params={Object.fromEntries(Object.entries(params).filter(([k]) => !["bbox", "width", "height"].includes(k)))} bbox={fmtBbox(current.bbox)}
              width={imgSize.w} height={imgSize.h} localUrl={current.url} host={options.compare} times={options.times ?? []} time={time} onTime={setTime} />
          )}
          {!display && zoom && showZoom && current?.bbox && imgSize && (
            <ZoomStrip params={Object.fromEntries(Object.entries(params).filter(([k]) => k !== "bbox"))} bbox={current.bbox} width={imgSize.w} height={imgSize.h}
              currentUrl={current.url} rows={zoom.rows} {...(zoom.onLimits ? { onLimits: zoom.onLimits } : {})} onView={(b) => setView(fmtBbox(b))} />
          )}
          {!display && canCompare && (
            <p className="note preview-caption">
              {showBefore ? "Before" : "After"}: {describe(showBefore ? before : current)}
              {differs && <><br />Before and after were rendered with different settings (before: {describe(before)}).</>}
            </p>
          )}
        </>
      )}
      {tab === "caps" && root === "wms" && !noServer && <CapabilitiesView product={product} {...(variant ? { variant } : {})} tick={tick} paused={paused} {...(meta ? { meta } : {})} />}
      {tab === "cnf" && !noServer && <CnfView product={product} variant={variant} stages={options?.stages} tick={tick} paused={paused} />}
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

function CnfView({ product, variant, stages, tick, paused }: { product: string; variant?: string; stages?: Stage[]; tick: number; paused: boolean }) {
  const allowed = stages ?? [1, 2, 3, 4];
  const [stage, setStage] = useState<Stage>(4);
  const [cnf, setCnf] = useState<PreviewCnfDto>();
  const [problem, setProblem] = useState<Problem>();
  const at: Stage = allowed.includes(stage) ? stage : 4;
  useEffect(() => {
    if (paused) return;
    let live = true;
    setProblem(undefined);
    getJson<PreviewCnfDto>("/api/preview/cnf", { product, ...(variant ? { variant } : {}), stage: String(at) }).then((r) => {
      if (!live) return;
      if (r.ok) setCnf(r.value); else { setCnf(undefined); setProblem(problemOf(r)); }
    }, (e: unknown) => { if (live) { setCnf(undefined); setProblem({ text: e instanceof Error ? e.message : String(e) }); } });
    return () => { live = false; };
  }, [product, variant, at, tick, paused]);
  const rows = useMemo(() => cnf && !cnf.equal ? hunks(lineDiff(pretty(comparedServer(cnf.server, cnf.core)), pretty(cnf.core))) : undefined, [cnf]);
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
      </div>
      {allowed.length < 4 && <p className="note">{VARIANT_STAGES}</p>}
      {problem && <ProblemText problem={problem} />}
      {cnf?.notes?.map((n) => <p key={n} className="note">{n}</p>)}
      {cnf?.equal && <p>The server and the editor resolve stage {cnf.stage} identically.</p>}
      {rows && (
        <DiffTable rows={rows} left="Server" right="Editor" />
      )}
    </div>
  );
}
