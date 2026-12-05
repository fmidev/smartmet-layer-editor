// The WMS preview's Display mode (spec 2026-12-05): the layer on a Leaflet map as a display application shows it,
// in 512 px tiles rendered by the SmartMet Server through the preview proxy, animated with the preview's time,
// with one of the server's layers under it (the background) and one over it (the foreground).
import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { PreviewBasemapsDto } from "@smartmet-layer-editor/server/dto";
import { getBlob, getJson, type Fetched } from "../api";
import { useHelpTopic } from "../help/Help";
import { fmtBbox, type Bbox } from "../preview/mapView";
import { defaultLayers, EUROPE_3857, loadDisplay, MAX_LAT, opacities, resolveLayer, saveDisplay, tileBbox, TILE, type Opacities } from "../preview/display";

/** How many times after the one shown are loaded in advance (hidden), so playback swaps in ready frames. */
export const PRELOAD = 2;

interface TileSource { path: string; params: Record<string, string>; onError?: (f: Fetched<Blob>) => void }

/** Tiles fetched with the session token (fetch, not <img src>) and shown through blob: URLs. */
class FetchedTiles extends L.GridLayer {
  constructor(private readonly source: TileSource, opts: L.GridLayerOptions) {
    super(opts);
    this.on("tileunload", (e: L.TileEvent) => (e.tile as HTMLElement & { abort?: AbortController }).abort?.abort());
  }

  protected override createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const img = document.createElement("img") as HTMLImageElement & { abort?: AbortController };
    img.alt = "";
    img.setAttribute("role", "presentation");
    const ctl = new AbortController();
    img.abort = ctl;
    const box = tileBbox(coords.x, coords.y, coords.z, TILE);
    const { path, params, onError } = this.source;
    getBlob(path, { ...params, bbox: fmtBbox(box), width: String(TILE), height: String(TILE) }, ctl.signal).then((r) => {
      if (ctl.signal.aborted) return;
      if (!r.ok) { onError?.(r); done(new Error("tile"), img); return; }
      const url = URL.createObjectURL(r.value);
      const free = () => URL.revokeObjectURL(url);
      img.onload = () => { free(); done(undefined, img); };
      img.onerror = () => { free(); done(new Error("tile"), img); };
      img.src = url;
    }, (e: unknown) => { if (!ctl.signal.aborted) done(e instanceof Error ? e : new Error(String(e)), img); });
    return img;
  }
}

const toLatLng = (x: number, y: number) => L.Projection.SphericalMercator.unproject(L.point(x, y));
const boundsOf = (b: Bbox) => L.latLngBounds(toLatLng(b[0], b[1]), toLatLng(b[2], b[3]));
/**
 * The world of EPSG:3857. Tile layers are bounded by it: Leaflet wraps longitudes in EPSG:3857 (wrapLng), so
 * noWrap alone still asks tiles beyond the antimeridian and left of x = 0.
 */
const WORLD = L.latLngBounds([-MAX_LAT, -180], [MAX_LAT, 180]);
const tileOptions = (pane: string, opacity: number): L.GridLayerOptions =>
  ({ tileSize: TILE, pane: `display-${pane}`, className: `display-${pane}`, noWrap: true, bounds: WORLD, opacity });

const PANES = { background: 200, layer: 300, foreground: 350 } as const;

export interface DisplayMapProps {
  /** the preview's parameters of the layer (product, variant, style, elevation): each tile is a preview map of its box */
  params: Record<string, string>;
  time: string;
  times: string[];
  /** the layer's own area (EPSG:3857), the first view */
  area?: Bbox;
  /** bumped by Reload, a save and the server's state: the layer's tiles are rendered again */
  refresh: number;
  /** bumped by Reload and the server's state only: the background, the foreground and their list are asked again */
  reload: number;
  /** whose settings: see displayServerKey */
  server: string;
  /** the frame of this time is shown (its tiles have arrived); "" while the frame of the time is not shown yet */
  onFrame: (time: string) => void;
  /** the text of a failed request (the preview's problemOf) */
  problemText: (f: { status: number; body: unknown }) => string;
}

/**
 * A background or foreground: one tiled layer, none for "" or at opacity 0 (no requests). A new one (another
 * layer, a Reload, a time of a layer with times) is drawn over the old one, which goes once the new one has loaded.
 */
function useOverlay(map: L.Map | undefined, which: "background" | "foreground", name: string, time: string, opacity: number, reload: number,
  problemText: (f: Fetched<Blob> & { ok: false }) => string, onProblem: (text: string | undefined) => void) {
  const current = useRef<FetchedTiles | undefined>(undefined);
  const retiring = useRef<FetchedTiles[]>([]);
  const opacityRef = useRef(opacity);
  opacityRef.current = opacity;
  const report = useRef({ problemText, onProblem });
  report.current = { problemText, onProblem };
  const on = name !== "" && opacity > 0;
  useEffect(() => {
    if (!map) return;
    const retire = () => { for (const l of retiring.current) l.remove(); retiring.current = []; };
    if (!on) {
      current.current?.remove(); current.current = undefined; retire();
      report.current.onProblem(undefined);
      return;
    }
    const l: FetchedTiles = new FetchedTiles({ path: "/api/preview/basemap", params: { layer: name, v: String(reload), ...(time ? { time } : {}) },
      onError: (f) => { if (current.current === l && !f.ok) report.current.onProblem(report.current.problemText(f)); } }, tileOptions(which, opacityRef.current));
    if (current.current) retiring.current.push(current.current);
    current.current = l;
    report.current.onProblem(undefined);
    l.addTo(map);
    const swap = () => { if (current.current === l) retire(); };
    l.on("load", swap);
    if (!l.isLoading()) swap();
  }, [map, which, name, on, reload, time]);
  useEffect(() => { current.current?.setOpacity(opacity); }, [opacity]);
  // the map takes its layers with it
  useEffect(() => () => { current.current = undefined; retiring.current = []; }, [map]);
}

interface Frame { layer: FetchedTiles; loaded: boolean; /** the first failed tile of its last round of tiles */ error?: string }

export function DisplayMap({ params, time, times, area, refresh, reload, server, onFrame, problemText }: DisplayMapProps) {
  useHelpTopic("wms-display");
  const host = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map>();
  const [dto, setDto] = useState<PreviewBasemapsDto>();
  const [listProblem, setListProblem] = useState<string>();
  const [frameProblem, setFrameProblem] = useState<string>();
  const [bgProblem, setBgProblem] = useState<string>();
  const [fgProblem, setFgProblem] = useState<string>();
  const kept = useMemo(() => loadDisplay(server), [server]);
  const [chosen, setChosen] = useState<{ background?: string; foreground?: string }>(() => ({
    ...(kept.background !== undefined ? { background: kept.background } : {}),
    ...(kept.foreground !== undefined ? { foreground: kept.foreground } : {}),
  }));
  const [opacity, setOpacity] = useState<Opacities>(() => opacities(kept.opacity));
  const keptFor = useRef(server);
  useEffect(() => {
    if (keptFor.current === server) return;
    keptFor.current = server;
    setChosen({ ...(kept.background !== undefined ? { background: kept.background } : {}), ...(kept.foreground !== undefined ? { foreground: kept.foreground } : {}) });
    setOpacity(opacities(kept.opacity));
  }, [server, kept]);
  const dflt = defaultLayers(dto);
  const background = resolveLayer(chosen.background, dto, dflt.background);
  const foreground = resolveLayer(chosen.foreground, dto, dflt.foreground);
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;
  const home = area ?? EUROPE_3857;

  // The map, once.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const m = L.map(el, { attributionControl: false, minZoom: 1, maxZoom: 14, zoomSnap: 1, worldCopyJump: false, maxBounds: WORLD, maxBoundsViscosity: 1 });
    for (const [name, z] of Object.entries(PANES)) m.createPane(`display-${name}`).style.zIndex = String(z);
    m.fitBounds(boundsOf(home));
    setMap(m);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => m.invalidateSize()) : undefined;
    ro?.observe(el);
    return () => { ro?.disconnect(); m.remove(); frames.current.clear(); shown.current = undefined; setMap(undefined); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The options' area arriving later: the first view.
  const areaKey = area ? fmtBbox(area) : "";
  const firstArea = useRef(areaKey);
  useEffect(() => {
    if (!map || !area || areaKey === firstArea.current) return;
    firstArea.current = areaKey;
    map.fitBounds(boundsOf(area));
  }, [map, areaKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The candidates for the background and the foreground.
  useEffect(() => {
    let live = true;
    getJson<PreviewBasemapsDto>("/api/preview/basemaps").then((r) => {
      if (!live) return;
      if (r.ok) { setDto(r.value); setListProblem(undefined); } else setListProblem(problemText(r));
    }, (e: unknown) => { if (live) setListProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (which: "background" | "foreground", name: string) => {
    setChosen((c) => ({ ...c, [which]: name }));
    saveDisplay(server, { [which]: name });
  };
  const fade = (which: keyof Opacities, v: number) => {
    setOpacity((o) => ({ ...o, [which]: v }));
    saveDisplay(server, { opacity: { [which]: v } });
  };

  // A background or foreground with a time dimension follows the map's time.
  const timed = (name: string) => (dto?.layers.find((l) => l.name === name)?.time === true ? time : "");
  useOverlay(map, "background", background, timed(background), opacity.background, reload, problemText, setBgProblem);
  useOverlay(map, "foreground", foreground, timed(foreground), opacity.foreground, reload, problemText, setFgProblem);

  // The layer: one tiled layer (frame) per source and time; the time shown and the next PRELOAD ones (hidden)
  // are loaded, and a frame is shown once its tiles have arrived. The frame shown before (another time, or the
  // layer before a save or Reload) stays until then, so the map never goes blank.
  const source = JSON.stringify({ ...params, v: String(refresh) });
  const frames = useRef(new Map<string, Frame>());
  const shown = useRef<string | undefined>(undefined);
  const layerOn = opacity.layer > 0;
  const now = useRef({ source, time, times, opacity: opacity.layer });
  now.current = { source, time, times, opacity: opacity.layer };
  const keyOf = (src: string, t: string) => `${src}\n${t}`;
  const wantedTimes = (t: string, ts: string[]) => { const at = ts.indexOf(t); return at < 0 ? [t] : ts.slice(at, at + 1 + PRELOAD); };
  /** Shows the frame of the current source and time if it has loaded; true when it is shown. */
  const reveal = (): boolean => {
    const { source: src, time: t, times: ts, opacity: o } = now.current;
    const cur = keyOf(src, t);
    const f = frames.current.get(cur);
    if (!f?.loaded) return false;
    for (const [k, g] of frames.current) g.layer.setOpacity(k === cur ? o : 0);
    shown.current = cur;
    const keep = new Set(wantedTimes(t, ts).map((x) => keyOf(src, x)));
    for (const [k, g] of frames.current) if (!keep.has(k)) { g.layer.remove(); frames.current.delete(k); }
    setFrameProblem(f.error);
    onFrameRef.current(t);
    return true;
  };
  const revealRef = useRef(reveal);
  revealRef.current = reveal;
  useEffect(() => {
    if (!map) return;
    if (!layerOn) {
      for (const f of frames.current.values()) f.layer.remove();
      frames.current.clear(); shown.current = undefined;
      setFrameProblem(undefined);
      onFrameRef.current(time);
      return;
    }
    const p = JSON.parse(source) as Record<string, string>;
    const wanted = wantedTimes(time, times).map((t) => ({ t, key: keyOf(source, t) }));
    for (const { t, key } of wanted) {
      if (frames.current.has(key)) continue;
      const f: Frame = { layer: undefined as unknown as FetchedTiles, loaded: false };
      f.layer = new FetchedTiles({ path: "/api/preview/map", params: { ...p, format: "png", ...(t ? { time: t } : {}) },
        onError: (r) => {
          if (r.ok || f.error !== undefined) return;
          f.error = problemText(r);
          if (shown.current === key) setFrameProblem(f.error);
        } }, tileOptions("layer", 0));
      f.layer.on("loading", () => { f.loaded = false; f.error = undefined; });
      f.layer.on("load", () => {
        f.loaded = true;
        if (key === keyOf(now.current.source, now.current.time)) revealRef.current();
        else if (key === shown.current) setFrameProblem(f.error);
      });
      frames.current.set(key, f);
      f.layer.addTo(map);
      // nothing to load (the view is outside the world, or the map has no size yet): ready as it is
      if (!f.layer.isLoading()) f.loaded = true;
    }
    // what is neither wanted nor shown goes; the frame shown stays until the new one has arrived
    const keys = new Set(wanted.map((w) => w.key));
    for (const [k, g] of frames.current) if (k !== shown.current && !keys.has(k)) { g.layer.remove(); frames.current.delete(k); }
    // playback waits for this frame
    if (!reveal()) onFrameRef.current("");
  }, [map, source, layerOn, time, times]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const f = shown.current === undefined ? undefined : frames.current.get(shown.current);
    f?.layer.setOpacity(opacity.layer);
  }, [opacity.layer]);
  const tileProblem = frameProblem ?? bgProblem ?? fgProblem;

  const picker = (which: "background" | "foreground", value: string) => {
    const osm = dto?.styles.flatMap((s) => {
      const name = which === "background" ? s.base : s.labels;
      return name ? [{ name, title: `${s.title}${which === "foreground" ? " (borders and names)" : ""}` }] : [];
    }) ?? [];
    const label = which === "background" ? "Background" : "Foreground";
    return (
      <label>{label} <select aria-label={label} value={value} title={which === "background" ? "A layer of the server drawn under the layer" : "A layer of the server drawn over the layer (e.g. borders and place names)"}
        onChange={(e) => choose(which, e.target.value)}>
        <option value="">(none)</option>
        {value !== "" && !osm.some((o) => o.name === value) && !dto?.layers.some((l) => l.name === value) && <option value={value}>{value}</option>}
        {osm.length > 0 && <optgroup label="OpenStreetMap">{osm.map((o) => <option key={o.name} value={o.name}>{o.title}</option>)}</optgroup>}
        {dto && dto.layers.length > 0 && <optgroup label="Server layers">{dto.layers.map((l) => <option key={l.name} value={l.name}>{l.title ? `${l.name}: ${l.title}` : l.name}</option>)}</optgroup>}
      </select>{slider(`${label} opacity`, which)}</label>
    );
  };
  const slider = (label: string, which: keyof Opacities) => (
    <input type="range" className="display-opacity" aria-label={label} title={`${label}: ${Math.round(opacity[which] * 100)} % (0 removes it from the map)`}
      min={0} max={100} step={5} value={Math.round(opacity[which] * 100)} onChange={(e) => fade(which, Number(e.target.value) / 100)} />
  );

  return (
    <div className="display">
      <div className="preview-controls display-controls">
        {picker("background", background)}
        <label>Layer {slider("Layer opacity", "layer")}</label>
        {picker("foreground", foreground)}
        <button title="Back to the layer's own area" onClick={() => map?.fitBounds(boundsOf(home))}>Reset view</button>
      </div>
      {listProblem && <p className="note" role="status">The server's layers could not be listed for the background and the foreground: {listProblem}</p>}
      {tileProblem && <pre className="error preview-error" role="alert">{tileProblem}</pre>}
      <div ref={host} className="display-map" role="application" aria-label="Display map" tabIndex={0} />
    </div>
  );
}
