// Checks of what a WMS server advertises for a product in GetCapabilities: what clients (QGIS, OpenLayers apps,
// catalogues) show to users and need to request the layer. Compared also with the product file: the server reads a
// saved file about 30 s later.

import type { JsonValue } from "../types.js";

export interface CapsDimension { name: string; units?: string; default?: string; /** values listed (intervals expanded, at most 1000) */ count: number; first?: string; last?: string }
export interface CapsStyle { name: string; title?: string; abstract?: string; legend?: { width?: number; height?: number; format?: string } }
/** One named layer of GetCapabilities as the editor shows it (inherited CRS, dimensions and styles applied). */
export interface CapsLayerInfo {
  name: string;
  title?: string;
  abstract?: string;
  keywords: string[];
  queryable: boolean;
  crs: string[];
  /** EX_GeographicBoundingBox: west, south, east, north */
  geographic?: [number, number, number, number];
  dimensions: CapsDimension[];
  styles: CapsStyle[];
}
export interface CapsCheck { level: "error" | "warning" | "note"; text: string }

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: JsonValue | undefined) => (typeof v === "string" ? v : undefined);
const DAY = 86_400_000;
/** The CRS web clients ask for: Web Mercator and longitude-latitude. */
const WEB_CRS = ["EPSG:3857", "EPSG:4326"];

/** The product's own metadata: title, abstract and keyword (a string or a list). */
export function productMeta(product: JsonValue | undefined): { title?: string; abstract?: string; keywords?: string[]; hidden: boolean } {
  const p = isObj(product) ? product : {};
  const kw = p.keyword;
  const keywords = typeof kw === "string" ? [kw] : Array.isArray(kw) ? kw.filter((k): k is string => typeof k === "string") : undefined;
  const title = str(p.title), abstract = str(p.abstract);
  return { ...(title !== undefined ? { title } : {}), ...(abstract !== undefined ? { abstract } : {}), ...(keywords ? { keywords } : {}), hidden: p.hidden === true };
}

/** The checks of a layer's capabilities, worst first; `now` in ms for the age of the newest time. */
export function capabilitiesChecks(l: CapsLayerInfo, product: JsonValue | undefined, now: number): CapsCheck[] {
  const out: CapsCheck[] = [];
  const add = (level: CapsCheck["level"], text: string) => out.push({ level, text });
  const meta = productMeta(product);

  if (!l.title) add("error", "No title: clients list the layer by its name only. Set title in the product.");
  else if (l.title === l.name) add("warning", "The title is the layer's name: give it a title people understand.");
  if (!l.abstract) add("warning", "No abstract: catalogues and clients have nothing to describe the layer with. Set abstract in the product.");
  if (l.keywords.length === 0) add("note", "No keywords: catalogue searches do not find the layer by subject. Set keyword in the product (a list).");

  const differs = (a: string | undefined, b: string | undefined) => a !== undefined && (b ?? "") !== a;
  const stale = [
    differs(meta.title, l.title) ? "title" : undefined,
    differs(meta.abstract, l.abstract) ? "abstract" : undefined,
    meta.keywords !== undefined && [...meta.keywords].sort().join("\u0000") !== [...l.keywords].sort().join("\u0000") ? "keywords" : undefined,
  ].filter((x) => x !== undefined);
  if (stale.length) add("note", `The server still advertises the old ${stale.join(", ")}: it reads a saved product about 30 s later.`);

  for (const c of WEB_CRS) if (!l.crs.includes(c)) add("warning", `${c} is not offered: web map clients use it.`);
  if (!l.geographic) add("warning", "No EX_GeographicBoundingBox: clients cannot zoom to the layer.");

  const time = l.dimensions.find((d) => d.name === "time");
  if (time) {
    if (time.count === 0) add("error", "The time dimension lists no times: is the data on the server?");
    const last = time.last !== undefined ? Date.parse(time.last) : NaN;
    if (Number.isFinite(last) && now - last > 2 * DAY) add("note", `The newest time ${time.last} is ${Math.floor((now - last) / DAY)} days old: is the data updated (a test server has old data)?`);
  }

  if (l.styles.length === 0) add("note", "No styles: clients show no legend.");
  for (const s of l.styles) {
    if (!s.title) add("warning", `Style ${s.name} has no title: clients show its name.`);
    if (!s.legend) add("note", `Style ${s.name} has no legend (LegendURL): set legend_url_layer, or the server's legend settings.`);
  }
  const titles = l.styles.map((s) => s.title).filter((t): t is string => !!t);
  for (const t of new Set(titles.filter((t, i) => titles.indexOf(t) !== i))) add("warning", `Several styles are titled "${t}": users cannot tell them apart.`);

  if (!l.queryable) add("note", "Not queryable: GetFeatureInfo does not answer for this layer.");
  const order = { error: 0, warning: 1, note: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}
