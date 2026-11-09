// The preview proxy (spec §6): renders a product on the SmartMet Server and compares the server's
// resolution of it with core's. Every upstream request is built here from validated parameters: only
// GET <baseUrl>/wms and <baseUrl>/dali, a query made with URLSearchParams, a 30 s timeout, redirects
// never followed and the answer size capped. The UI never sends a URL or a raw upstream parameter.
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  expandWmsLayers,
  parseJsonDoc,
  resolveProduct,
  styleModel,
  toJson,
  type Checkout,
  type JsonPath,
  type JsonValue,
  type ProductRef,
  type RNode,
  type VariantResult,
} from "@smartmet-layer-editor/core";
import type { NoServerDto, PreviewCnfDto, PreviewErrorDto, PreviewOptionsDto, RelPath } from "./dto.js";
import { toAbs } from "./paths.js";
import { redact, type SmartmetManager } from "./smartmetd.js";

export interface PreviewOptions {
  /** upstream timeout, default 30 s */
  timeoutMs?: number;
  /** the largest upstream answer read, default 20 MB */
  maxBytes?: number;
  /** how long GetCapabilities is reused per server, default 30 s (a failure: 5 s) */
  capsTtlMs?: number;
}

export const UNLISTED_NOTE = "New layers appear in the server's capabilities about 30 s after saving; enter a time by hand meanwhile.";
const DALI_NOTE = "Dali products are not listed in any capabilities; enter a time inside the data period by hand.";
/** Europe in EPSG:3857, when neither the capabilities nor the product give a box. */
export const EUROPE_3857: Bbox = [-1500000, 4000000, 5000000, 11500000];
const MAX_TIMES = 1000;
const MAX_TEXT = 4000;
const MAX_DIFFERENCES = 50;
const MAX_SIDE = 4096;
const DEFAULT_WIDTH = 800;
const DEFAULT_HEIGHT = 600;
/** The headers of an image answer: it is shown through a blob: URL, never as a document of this origin. */
const IMAGE_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
};

type Bbox = [number, number, number, number];

// ---------------------------------------------------------------------------------------------
// Coordinates

const R = 6378137;
const MAX_LAT = 85.05112878;

/** Spherical Mercator (EPSG:3857) of a longitude and latitude in degrees. */
export function lonLatTo3857(lon: number, lat: number): [number, number] {
  const phi = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180;
  return [(R * lon * Math.PI) / 180, R * Math.log(Math.tan(Math.PI / 4 + phi / 2))];
}

const MERCATOR = new Set(["EPSG:3857", "EPSG:900913", "EPSG:3785", "EPSGA:3857"]);
const LONLAT = new Set(["EPSG:4326", "EPSGA:4326", "WGS84", "CRS:84", "EPSG:4258"]);

const num = (v: JsonValue | undefined): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/**
 * The product's own map area in EPSG:3857: `projection` with x1,y1,x2,y2 or `bbox` (in bboxcrs, else
 * crs), or cx,cy,resolution (km/pixel) with xsize,ysize. Only a Mercator or a longitude-latitude CRS is
 * converted; any other gives undefined.
 */
export function productBbox(root: RNode | undefined): Bbox | undefined {
  const top = root === undefined ? undefined : toJson(root);
  const proj = top !== null && typeof top === "object" && !Array.isArray(top) ? top.projection : undefined;
  if (proj === null || typeof proj !== "object" || Array.isArray(proj)) return undefined;
  const crsOf = (v: JsonValue | undefined) => (typeof v === "string" ? v.trim().toUpperCase() : undefined);
  const crs = crsOf(proj.bboxcrs) ?? crsOf(proj.crs);
  if (crs === undefined) return undefined;
  const merc = MERCATOR.has(crs);
  if (!merc && !LONLAT.has(crs)) return undefined;
  const to3857 = (x: number, y: number): [number, number] => (merc ? [x, y] : lonLatTo3857(x, y));

  let corners: number[] | undefined;
  const xs = [num(proj.x1), num(proj.y1), num(proj.x2), num(proj.y2)];
  if (xs.every((v) => v !== undefined)) corners = xs as number[];
  else if (typeof proj.bbox === "string") {
    const parts = proj.bbox.split(",").map((s) => Number(s.trim()));
    if (parts.length === 4 && parts.every(Number.isFinite)) corners = parts;
  }
  if (corners !== undefined) {
    const [a, b] = to3857(corners[0], corners[1]);
    const [c, d] = to3857(corners[2], corners[3]);
    return valid([Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)]);
  }
  const [cx, cy, res, xsize, ysize] = [num(proj.cx), num(proj.cy), num(proj.resolution), num(proj.xsize), num(proj.ysize)];
  if (cx === undefined || cy === undefined || res === undefined || xsize === undefined || ysize === undefined) return undefined;
  const [x, y] = to3857(cx, cy);
  // Mercator stretches distances by 1/cos(latitude).
  const scale = merc ? 1 : 1 / Math.cos((Math.max(-MAX_LAT, Math.min(MAX_LAT, cy)) * Math.PI) / 180);
  const hx = (xsize / 2) * res * 1000 * scale;
  const hy = (ysize / 2) * res * 1000 * scale;
  return valid([x - hx, y - hy, x + hx, y + hy]);
}

const valid = (b: Bbox): Bbox | undefined => (b.every(Number.isFinite) && b[2] > b[0] && b[3] > b[1] ? b : undefined);

/** The box widened (around its centre) to the image's aspect ratio, so the map is not distorted. */
export function fitAspect(b: Bbox, width: number, height: number): Bbox {
  const [x1, y1, x2, y2] = b;
  const w = x2 - x1;
  const h = y2 - y1;
  const want = width / height;
  if (w / h < want) {
    const cx = (x1 + x2) / 2;
    const nw = h * want;
    return [cx - nw / 2, y1, cx + nw / 2, y2];
  }
  const cy = (y1 + y2) / 2;
  const nh = w / want;
  return [x1, cy - nh / 2, x2, cy + nh / 2];
}

const fmtNum = (v: number) => String(Number(v.toFixed(3)));
const fmtBbox = (b: Bbox) => b.map(fmtNum).join(",");

// ---------------------------------------------------------------------------------------------
// GetCapabilities

interface El {
  name: string;
  attrs: Record<string, string>;
  children: El[];
  text: string;
}

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
function decodeEntities(s: string): string {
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
function parseXml(xml: string): El {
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
  times?: string[];
  defaultTime?: string;
  elevations?: number[];
  styles: { name: string; title?: string }[];
  bbox3857?: Bbox;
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

const isoOf = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, "Z");

/** The values of a time Dimension: lists and start/end/period intervals expanded; the last MAX_TIMES kept. */
function expandTimes(text: string): string[] {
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
  interface Inherited { dims: Map<string, El>; styles: { name: string; title?: string }[]; bbox?: Bbox }
  const walk = (e: El, inh: Inherited) => {
    if (e.name !== "Layer") {
      for (const c of e.children) walk(c, inh);
      return;
    }
    const dims = new Map(inh.dims);
    const styles = [...inh.styles];
    let bbox = inh.bbox;
    for (const c of e.children) {
      if (c.name === "Dimension" && c.attrs.name !== undefined) dims.set(c.attrs.name.toLowerCase(), c);
      else if (c.name === "Style") {
        const name = childText(c, "Name");
        const title = childText(c, "Title");
        if (name !== undefined && name !== "" && !styles.some((s) => s.name === name))
          styles.push({ name, ...(title !== undefined && title !== "" ? { title } : {}) });
      } else if (c.name === "BoundingBox" && (c.attrs.CRS ?? c.attrs.SRS) === "EPSG:3857") {
        const b = valid(["minx", "miny", "maxx", "maxy"].map((k) => Number(c.attrs[k])) as Bbox);
        if (b !== undefined) bbox = b;
      }
    }
    const name = childText(e, "Name");
    if (name !== undefined && name !== "") {
      const caps: LayerCaps = { name, styles, ...(bbox !== undefined ? { bbox3857: bbox } : {}) };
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
    for (const c of e.children) if (c.name === "Layer") walk(c, { dims, styles, ...(bbox !== undefined ? { bbox } : {}) });
  };
  walk(parseXml(xml), { dims: new Map(), styles: [] });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Comparison

const isObject = (v: JsonValue): v is { [k: string]: JsonValue } => v !== null && typeof v === "object" && !Array.isArray(v);
const byteOrder = (a: string, b: string) => (Buffer.compare(Buffer.from(a), Buffer.from(b)));

/** The paths where `server` and `core` differ (object key order ignored), at most `limit`. */
export function jsonDifferences(server: JsonValue | undefined, core: JsonValue | undefined, limit = MAX_DIFFERENCES): PreviewCnfDto["differences"] {
  const out: PreviewCnfDto["differences"] = [];
  const walk = (s: JsonValue | undefined, c: JsonValue | undefined, path: JsonPath) => {
    if (out.length >= limit) return;
    if (s !== undefined && c !== undefined) {
      if (isObject(s) && isObject(c)) {
        const keys = [...new Set([...Object.keys(s), ...Object.keys(c)])].sort(byteOrder);
        for (const k of keys) walk(s[k], c[k], [...path, k]);
        return;
      }
      if (Array.isArray(s) && Array.isArray(c)) {
        for (let i = 0; i < Math.max(s.length, c.length); i++) walk(s[i], c[i], [...path, i]);
        return;
      }
      if (s === c) return;
    }
    out.push({ path, ...(s !== undefined ? { server: s } : {}), ...(c !== undefined ? { core: c } : {}) });
  };
  walk(server, core, []);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Upstream

/** An answer (any status), or no answer (status 0: timeout, refused, too large). */
type Answer = { status: number; type: string; bytes: Buffer; headers: Headers };
type Upstream = Answer | { status: 0; error: string };

class BadParam extends Error {}

/** A Fastify reply already sent (validation failed). */
type Sent = { sent: FastifyReply };

export function registerPreviewApi(
  app: FastifyInstance,
  co: Checkout,
  smartmet: SmartmetManager,
  productAt: (rel: RelPath, abs: string) => ProductRef | undefined,
  opts: PreviewOptions = {},
): void {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxBytes = opts.maxBytes ?? 20 * 1024 * 1024;
  const capsTtl = opts.capsTtlMs ?? 30_000;

  const sanitize = (text: string): string => {
    let t = redact(co.path, "<checkout>")(text);
    const dir = smartmet.configDir();
    if (dir !== undefined) t = redact(dir, "<config>")(t);
    t = t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
    return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT)}…` : t;
  };

  async function fetchUpstream(base: string, path: "/wms" | "/dali", params: URLSearchParams): Promise<Upstream> {
    const url = `${base}${path}?${params.toString()}`;
    try {
      const res = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
      const chunks: Buffer[] = [];
      let total = 0;
      if (res.body !== null) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel();
            return { status: 0, error: `the server's answer is larger than ${sizeText(maxBytes)}` };
          }
          chunks.push(Buffer.from(value));
        }
      }
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      return { status: res.status, type, bytes: Buffer.concat(chunks), headers: res.headers };
    } catch (err) {
      const e = err as Error;
      if (e.name === "TimeoutError" || e.name === "AbortError") return { status: 0, error: `no answer within ${Math.round(timeoutMs / 1000)} s` };
      const cause = (e as { cause?: { code?: string; message?: string } }).cause;
      return { status: 0, error: `cannot reach the server: ${cause?.code ?? cause?.message ?? e.message}` };
    }
  }

  /** The error text of an upstream answer: the ServiceException, else X-WMS-Error / X-Dali-Error, else the body. */
  const errorText = (u: Upstream): string => {
    if (!("bytes" in u)) return sanitize(u.error);
    const body = u.bytes.toString("utf8");
    if (u.type.includes("xml") || body.trimStart().startsWith("<")) {
      const found = [...body.matchAll(/<(?:\w+:)?ServiceException\b[^>]*>([\s\S]*?)<\/(?:\w+:)?ServiceException>/g)].map((m) =>
        decodeEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).trim().replace(/\s*\n\s*/g, "\n"),
      );
      if (found.length > 0) return sanitize(found.join("\n"));
    }
    for (const h of ["x-wms-error", "x-dali-error"]) {
      const v = u.headers.get(h);
      // header values arrive as latin1 bytes; the server writes UTF-8
      if (v !== null && v !== "") return sanitize(Buffer.from(v, "latin1").toString("utf8"));
    }
    if (u.status >= 300 && u.status < 400) return `the server redirected (HTTP ${u.status}); redirects are not followed`;
    if (/^(text\/|application\/(json|xml))/.test(u.type) && body.trim() !== "") return sanitize(body.slice(0, MAX_TEXT));
    return u.status === 200 ? `unexpected answer (${u.type || "no content type"})` : `HTTP ${u.status}`;
  };

  const serverError = (reply: FastifyReply, u: Upstream, code = 502, error: PreviewErrorDto["error"] = "server") =>
    reply.code(code).send({ error, status: u.status, text: errorText(u) } satisfies PreviewErrorDto);

  // GetCapabilities, one fetch per server per TTL.
  type Caps = { ok: true; layers: Map<string, LayerCaps> } | { ok: false; upstream: Upstream };
  const capsCache = new Map<string, { at: number; ttl: number; value: Promise<Caps> }>();
  const capabilities = (base: string): Promise<Caps> => {
    const now = Date.now();
    // a restarted managed server has a new port: drop what has expired
    for (const [k, e] of capsCache) if (now - e.at >= e.ttl) capsCache.delete(k);
    const hit = capsCache.get(base);
    if (hit !== undefined && now - hit.at < hit.ttl) return hit.value;
    const entry = { at: now, ttl: capsTtl, value: Promise.resolve<Caps>({ ok: false, upstream: { status: 0, error: "" } }) };
    entry.value = (async (): Promise<Caps> => {
      const u = await fetchUpstream(base, "/wms", new URLSearchParams({ service: "WMS", request: "GetCapabilities", version: "1.3.0" }));
      if ("bytes" in u && u.status === 200) {
        try {
          return { ok: true, layers: parseCapabilities(u.bytes.toString("utf8")) };
        } catch {
          // fall through: reported as a failure
        }
      }
      entry.ttl = Math.min(capsTtl, 5000);
      return { ok: false, upstream: u };
    })();
    capsCache.set(base, entry);
    return entry.value;
  };

  // --- parameters ---

  /** A single query parameter (a repeated one is refused), or undefined. */
  const one = (query: unknown, key: string): string | undefined => {
    const v = (query as Record<string, unknown>)[key];
    if (v === undefined) return undefined;
    if (typeof v !== "string") throw new BadParam(`Parameter ${key} given more than once`);
    return v;
  };

  const intParam = (query: unknown, key: string, dflt: number): number => {
    const v = one(query, key);
    if (v === undefined || v === "") return dflt;
    if (!/^\d{1,4}$/.test(v) || Number(v) < 1 || Number(v) > MAX_SIDE) throw new BadParam(`${key} must be an integer 1..${MAX_SIDE}`);
    return Number(v);
  };

  /** ISO 8601 UTC time (Z), seconds and fractions optional. */
  const timeParam = (query: unknown): Date | undefined => {
    const v = one(query, "time");
    if (v === undefined || v === "") return undefined;
    const m = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/.exec(v);
    const d = m === null ? NaN : Date.parse(v);
    if (!Number.isFinite(d)) throw new BadParam("time must be ISO 8601 UTC, e.g. 2008-08-05T12:00:00Z");
    return new Date(d);
  };

  interface Target {
    p: ProductRef;
    /** WMS: the layer (the variant) previewed */
    layer?: VariantResult & { name: string };
  }

  /** The product and, for WMS, the variant; a 404/400/503 reply when they are not usable. */
  const target = (query: unknown, reply: FastifyReply): (Target & { base: string }) | Sent => {
    const base = smartmet.baseUrl();
    if (base === undefined) return { sent: reply.code(503).send({ error: "no-server", status: smartmet.status() } satisfies NoServerDto) };
    const rel = one(query, "product");
    const abs = rel === undefined ? undefined : toAbs(co, rel);
    const p = rel === undefined || abs === undefined ? undefined : productAt(rel, abs);
    if (p === undefined) return { sent: reply.code(404).send({ error: "Product not found" }) };
    if (p.root === "csection") throw new BadParam("Preview is available for wms and dali products");
    const variant = one(query, "variant");
    if (p.root !== "wms") {
      if (variant !== undefined && variant !== "") throw new BadParam("Dali products have no variants");
      return { p, base };
    }
    const named = expandWmsLayers(co, p).layers.filter((l): l is VariantResult & { name: string } => l.name !== undefined && l.name !== "");
    const layer = variant === undefined || variant === "" ? named[0] : named.find((l) => l.name === variant);
    if (layer === undefined) {
      if (variant !== undefined && variant !== "") throw new BadParam("No such variant in the product");
      return { sent: reply.code(404).send({ error: "The product publishes no WMS layer" }) };
    }
    return { p, layer, base };
  };

  /** A style name of the product (or "default"), else a 400. Empty: the server's default. */
  const styleParam = (query: unknown, t: Target, key = "style"): string => {
    const s = one(query, key);
    if (s === undefined || s === "") return "";
    const names = new Set(["default", ...productStyles(t).map((x) => x.name)]);
    if (!names.has(s)) throw new BadParam("No such style in the product");
    return s;
  };

  const productStyles = (t: Target): { name: string; title?: string }[] => {
    if (t.layer?.root === undefined) return [];
    return styleModel({ product: t.p, root: t.layer.root, issues: [] }).styles
      .filter((s) => s.name !== "")
      .map((s) => ({ name: s.name, ...(typeof s.title === "string" ? { title: s.title } : {}) }));
  };

  /** The EPSG:3857 box: the capabilities', else the product's own, else Europe; fitted to the image. */
  const mapBbox = async (base: string, t: Target, width: number, height: number): Promise<Bbox> => {
    const caps = await capabilities(base);
    const listed = caps.ok ? caps.layers.get(t.layer!.name)?.bbox3857 : undefined;
    return fitAspect(listed ?? productBbox(t.layer!.root) ?? EUROPE_3857, width, height);
  };

  /** Runs a route body, answering 400 for a BadParam. */
  const guarded = (fn: (query: unknown, reply: FastifyReply) => Promise<unknown>) => async (request: { query: unknown }, reply: FastifyReply) => {
    try {
      return await fn(request.query, reply);
    } catch (err) {
      if (err instanceof BadParam) return reply.code(400).send({ error: err.message });
      throw err;
    }
  };

  const sendImage = (reply: FastifyReply, u: Answer) => reply.code(200).headers(IMAGE_HEADERS).type(u.type).send(u.bytes);
  const isImage = (u: Upstream, types: string[]): u is Answer => "bytes" in u && u.status === 200 && types.includes(u.type);

  app.get(
    "/api/preview/map",
    guarded(async (query, reply) => {
      const t = target(query, reply);
      if ("sent" in t) return t.sent;
      const format = one(query, "format") ?? "png";
      if (format !== "png" && format !== "svg") throw new BadParam("format must be png or svg");
      const width = intParam(query, "width", DEFAULT_WIDTH);
      const height = intParam(query, "height", DEFAULT_HEIGHT);
      const time = timeParam(query);
      const elevation = one(query, "elevation");
      if (elevation !== undefined && elevation !== "" && !(/^-?\d{1,7}(\.\d{1,6})?$/.test(elevation))) throw new BadParam("elevation must be a number");
      const mime = format === "png" ? "image/png" : "image/svg+xml";

      let u: Upstream;
      if (t.p.root === "wms") {
        const style = styleParam(query, t);
        const bbox = await mapBbox(t.base, t, width, height);
        const params = new URLSearchParams({
          service: "WMS",
          request: "GetMap",
          version: "1.3.0",
          layers: t.layer!.name,
          styles: style,
          crs: "EPSG:3857",
          bbox: fmtBbox(bbox),
          width: String(width),
          height: String(height),
          format: mime,
          transparent: "true",
        });
        if (time !== undefined) params.set("time", isoOf(time.getTime()));
        if (elevation !== undefined && elevation !== "") params.set("elevation", elevation);
        u = await fetchUpstream(t.base, "/wms", params);
      } else {
        const params = new URLSearchParams({ customer: t.p.customer, product: t.p.name, type: format });
        if (time !== undefined) params.set("time", daliTime(time));
        u = await fetchUpstream(t.base, "/dali", params);
      }
      return isImage(u, [mime]) ? sendImage(reply, u) : serverError(reply, u);
    }),
  );

  app.get(
    "/api/preview/legend",
    guarded(async (query, reply) => {
      const t = target(query, reply);
      if ("sent" in t) return t.sent;
      if (t.p.root !== "wms") return reply.code(404).send({ error: "no-legend", status: 0, text: "Dali products have no WMS legend" } satisfies PreviewErrorDto);
      const style = styleParam(query, t);
      const params = new URLSearchParams({ service: "WMS", request: "GetLegendGraphic", version: "1.3.0", sld_version: "1.1.0", layer: t.layer!.name });
      if (style !== "") params.set("style", style);
      params.set("format", "image/png");
      const u = await fetchUpstream(t.base, "/wms", params);
      if (isImage(u, ["image/png"])) return sendImage(reply, u);
      return u.status === 0 ? serverError(reply, u) : serverError(reply, u, 404, "no-legend");
    }),
  );

  app.get(
    "/api/preview/options",
    guarded(async (query, reply) => {
      const t = target(query, reply);
      if ("sent" in t) return t.sent;
      if (t.p.root !== "wms") return { listed: false, note: DALI_NOTE } satisfies PreviewOptionsDto;
      const caps = await capabilities(t.base);
      if (!caps.ok) return serverError(reply, caps.upstream);
      const l = caps.layers.get(t.layer!.name);
      if (l === undefined) {
        const styles = productStyles(t);
        return { listed: false, note: UNLISTED_NOTE, ...(styles.length > 0 ? { styles } : {}) } satisfies PreviewOptionsDto;
      }
      return {
        listed: true,
        ...(l.times !== undefined ? { times: l.times } : {}),
        ...(l.defaultTime !== undefined ? { defaultTime: l.defaultTime } : {}),
        ...(l.elevations !== undefined ? { elevations: l.elevations } : {}),
        ...(l.styles.length > 0 ? { styles: l.styles } : {}),
      } satisfies PreviewOptionsDto;
    }),
  );

  app.get(
    "/api/preview/cnf",
    guarded(async (query, reply) => {
      const t = target(query, reply);
      if ("sent" in t) return t.sent;
      const s = one(query, "stage") ?? "4";
      if (!/^[1-4]$/.test(s)) throw new BadParam("stage must be 1..4");
      const stage = Number(s) as 1 | 2 | 3 | 4;
      const notes: string[] = [];

      let u: Upstream;
      let core: JsonValue | undefined;
      if (t.p.root === "dali") {
        u = await fetchUpstream(t.base, "/dali", new URLSearchParams({ customer: t.p.customer, product: t.p.name, type: "cnf", stage: s }));
        const r = resolveProduct(co, t.p, { stage });
        core = r.root === undefined ? undefined : toJson(r.root);
      } else {
        // WMS GetMap stages: 1 parsed (core 1 and 2: no query-string references), 2 includes, 3 ref: paths.
        const wmsStage = Math.max(1, stage - 1);
        const bbox = await mapBbox(t.base, t, DEFAULT_WIDTH, DEFAULT_HEIGHT);
        const params = new URLSearchParams({
          service: "WMS",
          request: "GetMap",
          version: "1.3.0",
          layers: t.layer!.name,
          styles: "",
          crs: "EPSG:3857",
          bbox: fmtBbox(bbox),
          width: String(DEFAULT_WIDTH),
          height: String(DEFAULT_HEIGHT),
          format: "cnf",
          stage: String(wmsStage),
        });
        u = await fetchUpstream(t.base, "/wms", params);
        if (stage === 4) core = t.layer!.root === undefined ? undefined : toJson(t.layer!.root);
        else {
          const r = resolveProduct(co, t.p, { stage });
          core = r.root === undefined ? undefined : toJson(r.root);
          if (core !== undefined && isObject(core)) {
            const variants = core.variants;
            delete core.variants;
            if (variants !== undefined && variants !== null) notes.push("The server applies the variant at every stage; core's result here is without it (core applies variants from stage 4).");
          }
        }
      }
      if (!("bytes" in u) || u.status !== 200) return serverError(reply, u);
      const doc = parseJsonDoc(u.bytes.toString("utf8"));
      if (doc.value === undefined || doc.issues.some((i) => i.code === "json-syntax")) {
        return reply.code(502).send({ error: "server", status: u.status, text: "The server's answer is not JSON" } satisfies PreviewErrorDto);
      }
      const server = doc.value;
      let compared = server;
      if (t.p.root === "wms" && isObject(server) && core !== undefined && isObject(core)) {
        const copy = { ...server };
        for (const k of ["xmargin", "ymargin"]) if (k in copy && !(k in core)) delete copy[k];
        if (Object.keys(copy).length !== Object.keys(server).length) {
          compared = copy;
          notes.push("xmargin and ymargin added from the WMS default margin are left out of the comparison.");
        }
      }
      const differences = jsonDifferences(compared, core ?? null);
      return {
        server,
        core: core ?? null,
        equal: differences.length === 0,
        stage,
        differences,
        ...(notes.length > 0 ? { notes } : {}),
      } satisfies PreviewCnfDto;
    }),
  );
}

const sizeText = (n: number) => (n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MB` : `${Math.round(n / 1024)} kB`);

/** Dali's time parameter: YYYYMMDDHHMI in UTC. */
function daliTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}
