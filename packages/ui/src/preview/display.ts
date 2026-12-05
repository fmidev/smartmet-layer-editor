// The WMS preview's Display mode (spec 2026-12-05): the tile boxes of the Leaflet map, the background and
// foreground chosen by default, and the settings kept per server in the browser.
import type { PreviewBasemapsDto, SmartmetStatusDto } from "@smartmet-layer-editor/server/dto";
import type { Bbox } from "./mapView";

/** The tile size of the Display mode, in pixels. */
export const TILE = 512;
/** Half the EPSG:3857 world width in metres (π R). */
export const HALF_WORLD = Math.PI * 6378137;
/** Europe in EPSG:3857: the first view when the options give no area (as the server's own fallback). */
export const EUROPE_3857: Bbox = [-1500000, 4000000, 5000000, 11500000];
/** The latitude where the EPSG:3857 world ends (a square world). */
export const MAX_LAT = 85.0511287798;

/**
 * The EPSG:3857 box of tile (x, y) at zoom z of a Leaflet map in EPSG:3857 (256 · 2^z pixels across the
 * world, y down from the north edge), for tiles `size` pixels large.
 */
export function tileBbox(x: number, y: number, z: number, size = TILE): Bbox {
  const m = (2 * HALF_WORLD) / (256 * 2 ** z); // metres per pixel
  const x1 = -HALF_WORLD + x * size * m;
  const y2 = HALF_WORLD - y * size * m;
  return [x1, y2 - size * m, x1 + size * m, y2];
}

export type DisplayMode = "image" | "display";
export interface Opacities { background: number; layer: number; foreground: number }
/**
 * What the Display mode keeps per server. background and foreground: a layer name, "" none, absent the default
 * (the server's first OSM basemap style and its labels).
 */
export interface DisplaySettings { mode?: DisplayMode; background?: string; foreground?: string; opacity?: Partial<Opacities> }

export const DEFAULT_OPACITY: Opacities = { background: 1, layer: 1, foreground: 1 };

/** The default background and foreground: `basemap:osm:<first style>` and its labels when the server has them, else none. */
export function defaultLayers(dto: PreviewBasemapsDto | undefined): { background: string; foreground: string } {
  const first = dto?.styles[0];
  return { background: first?.base ?? "", foreground: first?.labels ?? "" };
}

/** A kept choice if the server still lists it ("" none is always valid), else the default. */
export function resolveLayer(chosen: string | undefined, dto: PreviewBasemapsDto | undefined, dflt: string): string {
  if (chosen === undefined) return dflt;
  if (chosen === "") return "";
  if (dto === undefined || dto.layers.some((l) => l.name === chosen) || dto.styles.some((s) => s.base === chosen || s.labels === chosen)) return chosen;
  return dflt;
}

/** The opacities with the defaults filled in and every value clamped to 0..1. */
export function opacities(o: Partial<Opacities> | undefined): Opacities {
  const v = (x: unknown, d: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : d);
  return { background: v(o?.background, DEFAULT_OPACITY.background), layer: v(o?.layer, DEFAULT_OPACITY.layer), foreground: v(o?.foreground, DEFAULT_OPACITY.foreground) };
}

/** Which server the settings belong to: its URL, or "managed" (a server started by Slayer gets a new port each time). */
export const displayServerKey = (s: SmartmetStatusDto | undefined): string => (s?.mode === "managed" ? "managed" : s?.url ?? s?.mode ?? "none");

const KEY = "smartmet-layer-editor.display";

const store = (get: () => Storage): Storage | undefined => {
  try { return get(); } catch { return undefined; }
};
const defaultStorage = () => window.localStorage;

/** The settings kept for this server, or {} (no storage, nothing kept, or something unreadable). */
export function loadDisplay(server: string, storage: () => Storage = defaultStorage): DisplaySettings {
  try {
    const all = JSON.parse(store(storage)?.getItem(KEY) ?? "{}") as Record<string, unknown>;
    const s = all?.[server];
    if (typeof s !== "object" || s === null || Array.isArray(s)) return {};
    const o = s as Record<string, unknown>;
    const out: DisplaySettings = {};
    if (o.mode === "image" || o.mode === "display") out.mode = o.mode;
    if (typeof o.background === "string") out.background = o.background;
    if (typeof o.foreground === "string") out.foreground = o.foreground;
    if (typeof o.opacity === "object" && o.opacity !== null) out.opacity = opacities(o.opacity as Partial<Opacities>);
    return out;
  } catch {
    return {};
  }
}

/** Merges `change` into the settings kept for this server; without storage nothing is kept. */
export function saveDisplay(server: string, change: DisplaySettings, storage: () => Storage = defaultStorage): void {
  try {
    const s = store(storage);
    if (s === undefined) return;
    let all: Record<string, DisplaySettings> = {};
    try {
      const v = JSON.parse(s.getItem(KEY) ?? "{}") as unknown;
      if (typeof v === "object" && v !== null && !Array.isArray(v)) all = v as Record<string, DisplaySettings>;
    } catch { /* replaced */ }
    const old = loadDisplay(server, () => s);
    all[server] = { ...old, ...change, ...(change.opacity || old.opacity ? { opacity: { ...old.opacity, ...change.opacity } } : {}) };
    s.setItem(KEY, JSON.stringify(all));
  } catch { /* storage full or blocked: not kept */ }
}
