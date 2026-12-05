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
import { defaultLayers, loadDisplay, opacities, resolveLayer, saveDisplay, tileBbox, TILE, type Opacities } from "../preview/display";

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

const PANES = { background: 200, layer: 300, foreground: 350 } as const;

export interface DisplayMapProps {
  /** the preview's parameters of the layer (product, variant, style, elevation): each tile is a preview map of its box */
  params: Record<string, string>;
  time: string;
  times: string[];
  /** the layer's own area (EPSG:3857), the first view */
  area?: Bbox;
  /** bumped by Reload, a save and the server's state: every tile is rendered again */
  refresh: number;
  /** whose settings: see displayServerKey */
  server: string;
  /** the frame of this time is shown (its tiles have arrived) */
  onFrame: (time: string) => void;
  /** the text of a failed request (the preview's problemOf) */
  problemText: (f: { status: number; body: unknown }) => string;
}

/** A background or foreground: one tiled layer, none for "" or at opacity 0 (no requests). */
function useOverlay(map: L.Map | undefined, which: "background" | "foreground", name: string, opacity: number, refresh: number, onError: (f: Fetched<Blob>) => void) {
  const layer = useRef<FetchedTiles | undefined>(undefined);
  const opacityRef = useRef(opacity);
  opacityRef.current = opacity;
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const on = name !== "" && opacity > 0;
  useEffect(() => {
    if (!map || !on) return;
    const l = new FetchedTiles({ path: "/api/preview/basemap", params: { layer: name, v: String(refresh) }, onError: (f) => errorRef.current(f) },
      { tileSize: TILE, pane: `display-${which}`, className: `display-${which}`, noWrap: true, opacity: opacityRef.current });
    l.addTo(map);
    layer.current = l;
    return () => { l.remove(); layer.current = undefined; };
  }, [map, which, name, on, refresh]);
  useEffect(() => { layer.current?.setOpacity(opacity); }, [opacity]);
}

export function DisplayMap({ params, time, times, area, refresh, server, onFrame, problemText }: DisplayMapProps) {
  useHelpTopic("wms-display");
  const host = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map>();
  const [dto, setDto] = useState<PreviewBasemapsDto>();
  const [listProblem, setListProblem] = useState<string>();
  const [tileProblem, setTileProblem] = useState<string>();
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

  // The map, once.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const m = L.map(el, { attributionControl: false, minZoom: 1, maxZoom: 14, zoomSnap: 1, worldCopyJump: false });
    for (const [name, z] of Object.entries(PANES)) m.createPane(`display-${name}`).style.zIndex = String(z);
    m.fitBounds(boundsOf(area ?? [-1500000, 4000000, 5000000, 11500000]));
    setMap(m);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => m.invalidateSize()) : undefined;
    ro?.observe(el);
    return () => { ro?.disconnect(); m.remove(); setMap(undefined); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Another layer (variant): its own area.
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
  }, [refresh]);

  const choose = (which: "background" | "foreground", name: string) => {
    setChosen((c) => ({ ...c, [which]: name }));
    saveDisplay(server, { [which]: name });
  };
  const fade = (which: keyof Opacities, v: number) => {
    setOpacity((o) => ({ ...o, [which]: v }));
    saveDisplay(server, { opacity: { [which]: v } });
  };

  const tileError = (f: Fetched<Blob>) => { if (!f.ok) setTileProblem(problemText(f)); };
  useOverlay(map, "background", background, opacity.background, refresh, tileError);
  useOverlay(map, "foreground", foreground, opacity.foreground, refresh, tileError);

  // The layer: one tiled layer per time; the time shown and the next PRELOAD ones (hidden) are loaded, and a
  // time is shown once its tiles have arrived (the one before stays until then).
  const source = JSON.stringify({ ...params, v: String(refresh) });
  const frames = useRef(new Map<string, { layer: FetchedTiles; loaded: boolean }>());
  const shown = useRef<string | undefined>(undefined);
  const layerOn = opacity.layer > 0;
  const clearFrames = () => { for (const f of frames.current.values()) f.layer.remove(); frames.current.clear(); shown.current = undefined; };
  useEffect(() => clearFrames, [map, source, layerOn]); // eslint-disable-line react-hooks/exhaustive-deps
  const timeRef = useRef(time);
  timeRef.current = time;
  const opacityRef = useRef(opacity.layer);
  opacityRef.current = opacity.layer;
  useEffect(() => {
    if (!map) return;
    if (!layerOn) { onFrameRef.current(time); return; }
    const at = times.indexOf(time);
    const wanted = at < 0 ? [time] : times.slice(at, at + 1 + PRELOAD);
    const reveal = () => {
      const now = timeRef.current;
      const f = frames.current.get(now);
      if (!f?.loaded) return;
      for (const [t, g] of frames.current) {
        g.layer.setOpacity(t === now ? opacityRef.current : 0);
      }
      shown.current = now;
      // frames neither wanted nor shown any more go
      const keep = new Set(times.indexOf(now) < 0 ? [now] : times.slice(times.indexOf(now), times.indexOf(now) + 1 + PRELOAD));
      for (const [t, g] of frames.current) if (!keep.has(t)) { g.layer.remove(); frames.current.delete(t); }
      onFrameRef.current(now);
    };
    const p = JSON.parse(source) as Record<string, string>;
    for (const t of wanted) {
      if (frames.current.has(t)) continue;
      const layer = new FetchedTiles({ path: "/api/preview/map", params: { ...p, format: "png", ...(t ? { time: t } : {}) }, onError: tileError },
        { tileSize: TILE, pane: "display-layer", className: "display-layer", noWrap: true, opacity: 0 });
      const f = { layer, loaded: false };
      layer.on("loading", () => { f.loaded = false; });
      layer.on("load", () => { f.loaded = true; if (t === timeRef.current) reveal(); });
      frames.current.set(t, f);
      layer.addTo(map);
      // nothing to load (the view is outside the world, or the map has no size yet): ready as it is
      if (!layer.isLoading()) f.loaded = true;
    }
    // a time already loaded is shown at once; otherwise the frame before stays until it has arrived
    for (const [t, g] of frames.current) if (t !== shown.current && !wanted.includes(t)) { g.layer.remove(); frames.current.delete(t); }
    reveal();
  }, [map, source, layerOn, time, times]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const f = shown.current === undefined ? undefined : frames.current.get(shown.current);
    f?.layer.setOpacity(opacity.layer);
  }, [opacity.layer]);
  // a new source or time: the errors of the old ones are stale
  useEffect(() => setTileProblem(undefined), [source, time, background, foreground]);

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
        <button title="Back to the layer's own area" onClick={() => { if (map) map.fitBounds(boundsOf(area ?? [-1500000, 4000000, 5000000, 11500000])); }}>Reset view</button>
      </div>
      {listProblem && <p className="note" role="status">The server's layers could not be listed for the background and the foreground: {listProblem}</p>}
      {tileProblem && <pre className="error preview-error" role="alert">{tileProblem}</pre>}
      <div ref={host} className="display-map" role="application" aria-label="Display map" tabIndex={0} />
    </div>
  );
}
