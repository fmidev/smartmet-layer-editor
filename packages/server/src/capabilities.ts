import type { CapsDimension, CapsLayerInfo, CapsStyle } from "@smartmet-layer-editor/core";

// The WMS 1.3.0 GetCapabilities document as the preview needs it: per named layer the time and
// elevation values, the styles and the EPSG:3857 bounding box, with what child layers inherit applied.

export type Bbox = [number, number, number, number];
const MAX_TIMES = 1000;

export const validBbox = (b: Bbox): Bbox | undefined => (b.every(Number.isFinite) && b[2] > b[0] && b[3] > b[1] ? b : undefined);
export const isoOf = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, "Z");

export interface El {
  name: string;
  attrs: Record<string, string>;
  children: El[];
  text: string;
}

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (all, e: string) => {
    if (e.startsWith("#x")) return safeChar(parseInt(e.slice(2), 16)) ?? all;
    if (e.startsWith("#")) return safeChar(parseInt(e.slice(1), 10)) ?? all;
    return ENTITY[e] ?? all;
  });
}
const safeChar = (c: number) => (Number.isInteger(c) && c >= 0 && c <= 0x10ffff ? String.fromCodePoint(c) : undefined);
const localName = (n: string) => n.slice(n.indexOf(":") + 1);
const START_TAG = /<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** A small non-validating XML reader: elements, attributes, text and CDATA; comments, PIs and DOCTYPE skipped. */
export function parseXml(xml: string): El {
  const root: El = { name: "", attrs: {}, children: [], text: "" };
  const stack: El[] = [root];
  let i = 0;
  const skipTo = (end: string, from: number) => {
    const j = xml.indexOf(end, from);
    return j < 0 ? xml.length : j + end.length;
  };
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    const top = stack[stack.length - 1];
    if (lt < 0) {
      top.text += decodeEntities(xml.slice(i));
      break;
    }
    if (lt > i) top.text += decodeEntities(xml.slice(i, lt));
    if (xml.startsWith("<!--", lt)) i = skipTo("-->", lt + 4);
    else if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      top.text += xml.slice(lt + 9, end < 0 ? xml.length : end);
      i = end < 0 ? xml.length : end + 3;
    } else if (xml.startsWith("<?", lt)) i = skipTo("?>", lt + 2);
    else if (xml.startsWith("<!", lt)) i = skipTo(">", lt + 2);
    else if (xml.startsWith("</", lt)) {
      const gt = xml.indexOf(">", lt);
      const name = localName(xml.slice(lt + 2, gt < 0 ? xml.length : gt).trim());
      const at = stack.map((e) => e.name).lastIndexOf(name);
      if (at > 0) stack.length = at;
      i = gt < 0 ? xml.length : gt + 1;
    } else {
      START_TAG.lastIndex = lt;
      const m = START_TAG.exec(xml);
      if (m === null) {
        top.text += "<";
        i = lt + 1;
        continue;
      }
      const el: El = { name: localName(m[1]), attrs: {}, children: [], text: "" };
      for (const a of m[2].matchAll(ATTR)) el.attrs[localName(a[1])] = decodeEntities(a[2] ?? a[3] ?? "");
      top.children.push(el);
      if (m[3] !== "/") stack.push(el);
      i = START_TAG.lastIndex;
    }
  }
  return root;
}

export interface LayerCaps {
  name: string;
  /** the layer's own Title and Abstract (not inherited) */
  title?: string;
  abstract?: string;
  times?: string[];
  defaultTime?: string;
  elevations?: number[];
  styles: { name: string; title?: string }[];
  bbox3857?: Bbox;
  /** everything the Capabilities view shows */
  info: CapsLayerInfo;
}

const child = (e: El, name: string) => e.children.find((c) => c.name === name);
const childText = (e: El, name: string) => {
  const c = child(e, name);
  return c === undefined ? undefined : c.text.trim();
};

/** ISO 8601 duration in milliseconds (weeks, days, hours, minutes, seconds); undefined for years or months. */
function durationMs(d: string): number | undefined {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(d.trim());
  if (m === null || d.trim() === "P" || d.trim().endsWith("T")) return undefined;
  const [w, day, h, min, s] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
  const ms = ((((w * 7 + day) * 24 + h) * 60 + min) * 60 + s) * 1000;
  return ms > 0 ? ms : undefined;
}


/** The values of a time Dimension: lists and start/end/period intervals expanded; the last MAX_TIMES kept. */
export function expandTimes(text: string): string[] {
  const out: string[] = [];
  for (const item of text.split(",").map((s) => s.trim()).filter((s) => s !== "")) {
    const parts = item.split("/");
    if (parts.length !== 3) {
      out.push(item);
      continue;
    }
    const start = Date.parse(parts[0]);
    const end = Date.parse(parts[1]);
    const step = durationMs(parts[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || step === undefined || end < start) {
      out.push(parts[0], parts[1]);
      continue;
    }
    const n = Math.floor((end - start) / step);
    for (let k = Math.max(0, n - MAX_TIMES + 1); k <= n; k++) out.push(isoOf(start + k * step));
  }
  return out.length > MAX_TIMES ? out.slice(out.length - MAX_TIMES) : out;
}

/** The named layers of a WMS 1.3.0 GetCapabilities document, with what child layers inherit applied. */
export function parseCapabilities(xml: string): Map<string, LayerCaps> {
  const out = new Map<string, LayerCaps>();
  interface Inherited { dims: Map<string, El>; styles: CapsStyle[]; bbox?: Bbox; crs: string[]; queryable: boolean; geographic?: [number, number, number, number] }
  const walk = (e: El, inh: Inherited) => {
    if (e.name !== "Layer") {
      for (const c of e.children) walk(c, inh);
      return;
    }
    const dims = new Map(inh.dims);
    const styles = [...inh.styles];
    let bbox = inh.bbox;
    const crs = [...inh.crs];
    let geographic = inh.geographic;
    const q = e.attrs.queryable;
    const queryable = q === undefined ? inh.queryable : q === "1" || q === "true";
    const keywords: string[] = [];
    for (const c of e.children) {
      if (c.name === "Dimension" && c.attrs.name !== undefined) dims.set(c.attrs.name.toLowerCase(), c);
      else if (c.name === "Style") {
        const name = childText(c, "Name");
        const title = childText(c, "Title");
        const abstract = childText(c, "Abstract");
        const lg = child(c, "LegendURL");
        const n = (v: string | undefined) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : undefined);
        const legend = lg === undefined ? undefined : { ...(n(lg.attrs.width) !== undefined ? { width: n(lg.attrs.width)! } : {}),
          ...(n(lg.attrs.height) !== undefined ? { height: n(lg.attrs.height)! } : {}), ...(childText(lg, "Format") ? { format: childText(lg, "Format")! } : {}) };
        if (name !== undefined && name !== "" && !styles.some((s) => s.name === name))
          styles.push({ name, ...(title !== undefined && title !== "" ? { title } : {}), ...(abstract ? { abstract } : {}), ...(legend ? { legend } : {}) });
      } else if (c.name === "CRS" || c.name === "SRS") {
        const v = c.text.trim();
        if (v !== "" && !crs.includes(v)) crs.push(v);
      } else if (c.name === "KeywordList") {
        for (const k of c.children) if (k.name === "Keyword" && k.text.trim() !== "") keywords.push(k.text.trim());
      } else if (c.name === "EX_GeographicBoundingBox") {
        const g = ["westBoundLongitude", "southBoundLatitude", "eastBoundLongitude", "northBoundLatitude"].map((k) => Number(childText(c, k)));
        if (g.every(Number.isFinite)) geographic = g as [number, number, number, number];
      } else if (c.name === "BoundingBox" && (c.attrs.CRS ?? c.attrs.SRS) === "EPSG:3857") {
        const b = validBbox(["minx", "miny", "maxx", "maxy"].map((k) => Number(c.attrs[k])) as Bbox);
        if (b !== undefined) bbox = b;
      }
    }
    const name = childText(e, "Name");
    if (name !== undefined && name !== "") {
      const title = childText(e, "Title");
      const abstract = childText(e, "Abstract");
      const dimensions: CapsDimension[] = [...dims.values()].map((d) => {
        const values = d.attrs.name!.toLowerCase() === "time" ? expandTimes(d.text) : d.text.split(",").map((x) => x.trim()).filter((x) => x !== "");
        return { name: d.attrs.name!.toLowerCase(), ...(d.attrs.units ? { units: d.attrs.units } : {}), ...(d.attrs.default ? { default: d.attrs.default } : {}),
          count: values.length, ...(values.length ? { first: values[0]!, last: values[values.length - 1]! } : {}) };
      });
      const caps: LayerCaps = {
        name,
        ...(title !== undefined ? { title } : {}),
        ...(abstract !== undefined ? { abstract } : {}),
        styles: styles.map((x) => ({ name: x.name, ...(x.title !== undefined ? { title: x.title } : {}) })),
        ...(bbox !== undefined ? { bbox3857: bbox } : {}),
        info: { name, ...(title ? { title } : {}), ...(abstract ? { abstract } : {}), keywords, queryable, crs, ...(geographic ? { geographic } : {}), dimensions, styles },
      };
      const time = dims.get("time");
      if (time !== undefined) {
        const times = expandTimes(time.text);
        if (times.length > 0) caps.times = times;
        const now = Date.now();
        const def = time.attrs.default;
        const latest = [...times].reverse().find((t) => Date.parse(t) <= now);
        const d = def !== undefined && def !== "" && def !== "current" ? def : (latest ?? times[0]);
        if (d !== undefined) caps.defaultTime = d;
      }
      const elev = dims.get("elevation");
      if (elev !== undefined) {
        const values = elev.text.split(",").map((s) => s.trim()).filter((s) => s !== "").map(Number).filter(Number.isFinite);
        if (values.length > 0) caps.elevations = values;
      }
      out.set(name, caps);
    }
    for (const c of e.children) if (c.name === "Layer") walk(c, { dims, styles, crs, queryable, ...(bbox !== undefined ? { bbox } : {}), ...(geographic ? { geographic } : {}) });
  };
  walk(parseXml(xml), { dims: new Map(), styles: [], crs: [], queryable: false });
  return out;
}
