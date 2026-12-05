// The preview proxy (spec §6): renders a product on the SmartMet Server and compares the server's
// resolution of it with core's. Every upstream request is built here from validated parameters: only
// GET <baseUrl>/wms and <baseUrl>/dali, a query made with URLSearchParams, a 30 s timeout, redirects
// never followed and the answer size capped. The UI never sends a URL or a raw upstream parameter.
import { readFileSync, statSync } from "node:fs";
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
import type { NoServerDto, PreviewBasemapsDto, PreviewCapabilitiesDto, PreviewFeatureInfoDto, PreviewCnfDto, PreviewErrorDto, PreviewOptionsDto, RelPath } from "./dto.js";
import { capabilitiesChecks, productMeta } from "@smartmet-layer-editor/core";
import { decodeEntities, isoOf, parseCapabilities, validBbox, type Bbox, type LayerCaps } from "./capabilities.js";
import { toAbs } from "./paths.js";
import { redact, type SmartmetManager } from "./smartmetd.js";
import { Limiter, ThumbnailCache, thumbnailDir } from "./thumbnails.js";
import { sha256 } from "./write.js";

export interface PreviewOptions {
  /** upstream timeout, default 30 s */
  timeoutMs?: number;
  /** the largest upstream answer read, default 20 MB */
  maxBytes?: number;
  /** how long GetCapabilities is reused per server after it completes, default 30 s (a failure: 5 s) */
  capsTtlMs?: number;
  /** how long a map waits for GetCapabilities (for the layer's box) before using the product's, default 5 s */
  capsBudgetMs?: number;
  /** where press product thumbnails are kept, default thumbnailDir(process.env) */
  thumbnailDir?: string;
  /** a second SmartMet Server (production) the preview compares with: server=compare in a preview request */
  compare?: string;
}

/** Press product thumbnails renders running upstream at a time. */
const THUMBNAIL_RENDERS = 3;
/** Cached thumbnails older than this are removed when the server starts. */
const THUMBNAIL_MAX_AGE_MS = 7 * 86_400_000;

export const UNLISTED_NOTE = "New layers appear in the server's capabilities about 30 s after saving; enter a time by hand meanwhile.";
/** A layer still unlisted this long after its product file was saved was not published by the server. */
export const UNLISTED_RECENT_MS = 40_000;
export const UNPUBLISHED_NOTE_MANAGED =
  "The server did not publish this layer — usually its producer has no data on this server (the managed server uses only test data). Give real engine configs with --smartmet-engines <dir> or use --smartmet <url>.";
export const UNPUBLISHED_NOTE_EXTERNAL =
  "The server did not publish this layer — usually its producer has no data on that server, or the server could not create the layer (see the server's log). If the status bar says the server reads other files, it does not see this checkout at all.";
const LAYER_FAILURE = /Unknown producer|Failed to create/i;

/**
 * The note for a WMS layer missing from GetCapabilities. The server lists a new layer about 30 s after the
 * file is saved, so a recently saved product gets "wait"; an older one (or a managed server whose error
 * lines name this product) was not published, typically because its producer is unknown to the server.
 */
export function unlistedNote(o: { ageMs: number | undefined; managed: boolean; errors?: string[]; product: RelPath; layer: string }): string {
  const unpublished = o.managed ? UNPUBLISHED_NOTE_MANAGED : UNPUBLISHED_NOTE_EXTERNAL;
  const failures = (o.errors ?? []).filter((l) => LAYER_FAILURE.test(l));
  const named = (o.errors ?? []).some((l) => l.includes(o.product) || l.includes(o.layer));
  if (o.ageMs === undefined || o.ageMs >= UNLISTED_RECENT_MS || named) return unpublished;
  if (o.managed && failures.length > 0) {
    return `${UNLISTED_NOTE} If it is still missing after that, its producer probably has no data on this server (the managed server uses only test data; it reports "${failures[0]}"): give real engine configs with --smartmet-engines <dir> or use --smartmet <url>.`;
  }
  return UNLISTED_NOTE;
}
const DALI_NOTE = "Dali products are not listed in any capabilities; enter a time inside the data period by hand.";
/** Europe in EPSG:3857, when neither the capabilities nor the product give a box. */
export const EUROPE_3857: Bbox = [-1500000, 4000000, 5000000, 11500000];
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

const valid = validBbox;
/** How long ago a file was saved, or undefined. */
function ageOf(abs: string): number | undefined {
  try {
    return Date.now() - statSync(abs).mtimeMs;
  } catch {
    return undefined;
  }
}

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

/**
 * The OpenStreetMap basemaps among a server's layers, in the server's order (leaflet-fmi's discovery):
 * `basemap:osm:<style>` (the background, no borders or names) with `basemap:osm-labels:<style>` (only the
 * borders and place names, transparent) when the server has it.
 */
export function basemapStyles(layers: Iterable<{ name: string; title?: string }>): PreviewBasemapsDto["styles"] {
  const list = [...layers];
  const labels = new Set(list.map((l) => l.name).filter((n) => n.startsWith("basemap:osm-labels:")));
  const out: PreviewBasemapsDto["styles"] = [];
  for (const l of list) {
    const m = /^basemap:osm:(.+)$/.exec(l.name);
    if (m === null || out.some((x) => x.style === m[1])) continue;
    const label = `basemap:osm-labels:${m[1]}`;
    out.push({ style: m[1], title: l.title ? l.title : m[1], base: l.name, ...(labels.has(label) ? { labels: label } : {}) });
  }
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
export type Answer = { status: number; type: string; bytes: Buffer; headers: Headers };
export type Upstream = Answer | { status: 0; error: string };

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
  const compareBase = opts.compare;
  const capsBudget = opts.capsBudgetMs ?? 5000;
  // Closing the app aborts what is still in flight (a background GetCapabilities, a slow map).
  const closing = new AbortController();
  app.addHook("onClose", async () => closing.abort());

  const sanitize = (text: string): string => {
    let t = redact(co.path, "<checkout>")(text);
    const dir = smartmet.configDir();
    if (dir !== undefined) t = redact(dir, "<config>")(t);
    t = t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
    return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT)}…` : t;
  };

  const fetchUpstream = (base: string, path: "/wms" | "/dali", params: URLSearchParams): Promise<Upstream> =>
    fetchUpstreamWith(base, path, params, { timeoutMs, maxBytes, signal: closing.signal });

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

  // GetCapabilities, one fetch per server at a time; the result is reused for capsTtl (a failure for
  // at most 5 s) counted from when it completed. A fetch in progress is shared.
  type Caps = { ok: true; layers: Map<string, LayerCaps> } | { ok: false; upstream: Upstream };
  interface CapsEntry { value: Promise<Caps>; /** when it completed; undefined while in progress */ at?: number; ttl: number }
  const capsCache = new Map<string, CapsEntry>();
  /** The last capabilities that arrived, per server (and namespace): what a tile is checked against while they are asked again. */
  const lastGood = new Map<string, Caps>();
  /** The capabilities, the last good ones at once when there are some (the expired ones are asked again meanwhile). */
  const capabilitiesNow = (base: string, namespace?: string): Promise<Caps> => {
    const fetching = capabilities(base, namespace);
    return Promise.resolve(lastGood.get(namespace === undefined ? base : `${base} namespace=${namespace}`) ?? fetching);
  };
  const fresh = (e: CapsEntry, now: number) => e.at === undefined || now - e.at < e.ttl;
  /** The server's capabilities; with a namespace only the layers in it (namespace=basemap: the OSM basemaps). */
  const capabilities = (base: string, namespace?: string): Promise<Caps> => {
    const now = Date.now();
    // a restarted managed server has a new port: drop what has expired
    for (const [k, e] of capsCache) if (!fresh(e, now)) capsCache.delete(k);
    const key = namespace === undefined ? base : `${base} namespace=${namespace}`;
    const hit = capsCache.get(key);
    if (hit !== undefined) return hit.value;
    const entry: CapsEntry = { ttl: capsTtl, value: Promise.resolve<Caps>({ ok: false, upstream: { status: 0, error: "" } }) };
    entry.value = (async (): Promise<Caps> => {
      const q = new URLSearchParams({ service: "WMS", request: "GetCapabilities", version: "1.3.0" });
      if (namespace !== undefined) q.set("namespace", namespace);
      const u = await fetchUpstream(base, "/wms", q);
      let result: Caps = { ok: false, upstream: u };
      if ("bytes" in u && u.status === 200) {
        try {
          result = { ok: true, layers: parseCapabilities(u.bytes.toString("utf8")) };
        } catch {
          // reported as a failure
        }
      }
      // a failure is asked again soon, except the basemap namespace: a server without basemaps need not be asked often
      if (!result.ok && namespace === undefined) entry.ttl = Math.min(capsTtl, 5000);
      if (result.ok) lastGood.set(key, result);
      entry.at = Date.now();
      return result;
    })();
    capsCache.set(key, entry);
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
  /** An EPSG:3857 box x1,y1,x2,y2 (the preview's pan and zoom), or undefined. */
  const bboxParam = (query: unknown): Bbox | undefined => {
    const v = one(query, "bbox");
    if (v === undefined) return undefined;
    const b = v.split(",").map((x) => Number(x.trim()));
    const ok = b.length === 4 && b.every(Number.isFinite) ? valid(b as Bbox) : undefined;
    if (!ok || ok[0] >= ok[2] || ok[1] >= ok[3]) throw new BadParam("bbox must be x1,y1,x2,y2 in EPSG:3857 with x1 < x2 and y1 < y2");
    return ok;
  };
  const timeParam = (query: unknown, name = "time"): Date | undefined => {
    const v = one(query, name);
    if (v === undefined || v === "") return undefined;
    const m = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/.exec(v);
    const d = m === null ? NaN : Date.parse(v);
    if (!Number.isFinite(d)) throw new BadParam(`${name} must be ISO 8601 UTC, e.g. 2008-08-05T12:00:00Z`);
    return new Date(d);
  };

  interface Target {
    p: ProductRef;
    /** the product file, checkout-relative and absolute */
    rel: RelPath;
    abs: string;
    /** WMS: the layer (the variant) previewed */
    layer?: VariantResult & { name: string };
    /** WMS: the product has variants */
    hasVariants?: boolean;
  }

  /** The product and, for WMS, the variant; a 404/400/503 reply when they are not usable. */
  /** The server a request is for: ours, or with server=compare the one compared with; a 503 reply when there is none. */
  const serverOf = (query: unknown, reply: FastifyReply): { base: string } | Sent => {
    const server = one(query, "server");
    if (server !== undefined && server !== "" && server !== "compare") throw new BadParam("server must be compare or absent");
    if (server === "compare" && compareBase === undefined) throw new BadParam("No server to compare with: start the editor with --compare <url>");
    const base = server === "compare" ? compareBase : smartmet.baseUrl();
    if (base === undefined) return { sent: reply.code(503).send({ error: "no-server", status: smartmet.status() } satisfies NoServerDto) };
    return { base };
  };

  const target = (query: unknown, reply: FastifyReply): (Target & { base: string }) | Sent => {
    const s = serverOf(query, reply);
    if ("sent" in s) return s;
    const { base } = s;
    const rel = one(query, "product");
    const abs = rel === undefined ? undefined : toAbs(co, rel);
    const p = rel === undefined || abs === undefined ? undefined : productAt(rel, abs);
    if (p === undefined || rel === undefined || abs === undefined) return { sent: reply.code(404).send({ error: "Product not found" }) };
    if (p.root === "csection") throw new BadParam("Preview is available for wms and dali products");
    const variant = one(query, "variant");
    if (p.root !== "wms") {
      if (variant !== undefined && variant !== "") throw new BadParam("Dali products have no variants");
      return { p, rel, abs, base };
    }
    const w = expandWmsLayers(co, p);
    const named = w.layers.filter((l): l is VariantResult & { name: string } => l.name !== undefined && l.name !== "");
    const layer = variant === undefined || variant === "" ? named[0] : named.find((l) => l.name === variant);
    if (layer === undefined) {
      if (variant !== undefined && variant !== "") throw new BadParam("No such variant in the product");
      return { sent: reply.code(404).send({ error: "The product publishes no WMS layer" }) };
    }
    return { p, rel, abs, layer, base, hasVariants: w.hasVariants };
  };

  /**
   * The cnf stages that compare: all for Dali and plain WMS layers; only 4 for a WMS variant, since the
   * server applies the variant at every stage and core only on the fully resolved layer.
   */
  const stagesOf = (t: Target): (1 | 2 | 3 | 4)[] => (t.hasVariants === true ? [4] : [1, 2, 3, 4]);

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

  /**
   * The EPSG:3857 box: the capabilities' (waited for at most capsBudget; the fetch goes on and is cached),
   * else the product's own, else Europe; fitted to the image.
   */
  const mapBbox = async (base: string, t: Target, width: number, height: number): Promise<Bbox> => {
    let timer: NodeJS.Timeout | undefined;
    const budget = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), capsBudget)));
    const caps = await Promise.race([capabilities(base), budget]).finally(() => clearTimeout(timer));
    const listed = caps?.ok === true ? caps.layers.get(t.layer!.name)?.bbox3857 : undefined;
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

  // The producers the server has data for (its querydata admin list): which layers of a product lack data.
  app.get(
    "/api/smartmet/producers",
    guarded(async (_query, reply) => {
      const base = smartmet.baseUrl();
      if (base === undefined) return reply.code(503).send({ error: "no-server", status: smartmet.status() } satisfies NoServerDto);
      const u = await fetchUpstreamWith(base, "/admin", new URLSearchParams({ what: "producers", format: "json" }),
        { timeoutMs, maxBytes: 8 * 1024 * 1024, signal: closing.signal });
      if (!("bytes" in u) || u.status !== 200) return { available: false, reason: `The server does not list its producers (${"bytes" in u ? u.status : u.error})` };
      let list: unknown;
      try { list = JSON.parse(u.bytes.toString("utf8")); } catch { list = undefined; }
      if (!Array.isArray(list)) return { available: false, reason: "The server's list of producers is not JSON" };
      const producers = list.flatMap((p: unknown) => {
        const o = (typeof p === "object" && p !== null ? p : {}) as Record<string, unknown>;
        if (typeof o.Producer !== "string") return [];
        const aliases = typeof o.aliases === "string" ? o.aliases.split(",").map((a) => a.trim()).filter(Boolean) : [];
        return [{ name: o.Producer, aliases, files: typeof o.NumberOfLoadedFiles === "number" ? o.NumberOfLoadedFiles : 0 }];
      });
      return { available: true, producers };
    }),
  );

  app.get(
    "/api/preview/map",
    guarded(async (query, reply) => {
      const t = target(query, reply);
      if ("sent" in t) return t.sent;
      const format = one(query, "format") ?? "png";
      if (format !== "png" && format !== "svg" && format !== "pdf") throw new BadParam("format must be png, svg or pdf");
      const width = intParam(query, "width", DEFAULT_WIDTH);
      const height = intParam(query, "height", DEFAULT_HEIGHT);
      const time = timeParam(query);
      const elevation = one(query, "elevation");
      if (elevation !== undefined && elevation !== "" && !(/^-?\d{1,7}(\.\d{1,6})?$/.test(elevation))) throw new BadParam("elevation must be a number");
      const mime = format === "png" ? "image/png" : format === "pdf" ? "application/pdf" : "image/svg+xml";
      // qid=1: the server marks each element with its layer's qid (data-qid): the press canvas, the WMS click-to-select.
      const qid = one(query, "qid");
      if (qid !== undefined && qid !== "" && qid !== "0" && qid !== "1") throw new BadParam("qid must be 0 or 1");
      const marked = qid === "1";
      // Press products: the run time and the day shift of the product day (press-layers.md §9.6), Dali only.
      const runtime = timeParam(query, "runtime");
      const dayshift = one(query, "dayshift");
      if (dayshift !== undefined && dayshift !== "" && !/^-?\d{1,3}$/.test(dayshift)) throw new BadParam("dayshift must be an integer");
      if ((runtime !== undefined || (dayshift ?? "") !== "") && t.p.root !== "dali") throw new BadParam("runtime and dayshift are for Dali products");
      if (marked && format !== "svg") throw new BadParam("qid marking is available for SVG only");
      // the print file of a press product, as the server makes it (Dali only; WMS GetMap has no PDF)
      if (format === "pdf" && t.p.root !== "dali") throw new BadParam("PDF is available for Dali products only");
      // Probe renders (editor suggestions B): Dali substitutions <qid>.<member>=<JSON>, a temporary variant that is never saved.
      const subst = substitutions(one(query, "subst"));
      if (subst.length > 0 && t.p.root !== "dali") throw new BadParam("subst is for Dali products");

      let u: Upstream;
      let drawn: string | undefined;
      if (t.p.root === "wms") {
        const style = styleParam(query, t);
        const asked = bboxParam(query);
        const bbox = asked ? fitAspect(asked, width, height) : await mapBbox(t.base, t, width, height);
        drawn = fmtBbox(bbox);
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
        if (marked) params.set("qidattributes", "1");
        u = await fetchUpstream(t.base, "/wms", params);
      } else {
        const params = new URLSearchParams({ customer: t.p.customer, product: t.p.name, type: format });
        if (time !== undefined) params.set("time", daliTime(time));
        if (marked) params.set("qidattributes", "1");
        if (runtime !== undefined) params.set("runtime", runtimeOf(runtime));
        if (dayshift !== undefined && dayshift !== "") params.set("dayshift", String(Number(dayshift)));
        for (const [k, v] of subst) params.set(k, v);
        u = await fetchUpstream(t.base, "/dali", params);
      }
      if (drawn !== undefined) void reply.header("x-bbox", drawn);
      return isImage(u, [mime]) ? sendImage(reply, u) : serverError(reply, u);
    }),
  );

  // GetFeatureInfo at a pixel of the preview's map (WMS): the values the server reports there (JSON).
  app.get(
    "/api/preview/featureinfo",
    guarded(async (query, reply) => {
      const t = target(query, reply);
      if ("sent" in t) return t.sent;
      if (t.p.root !== "wms") throw new BadParam("GetFeatureInfo is a WMS request");
      const width = intParam(query, "width", DEFAULT_WIDTH);
      const height = intParam(query, "height", DEFAULT_HEIGHT);
      const bbox = bboxParam(query);
      if (bbox === undefined) throw new BadParam("bbox is required: the box of the map clicked");
      const pixel = (k: string, max: number) => {
        const v = one(query, k);
        if (v === undefined || !/^\d{1,4}$/.test(v) || Number(v) >= max) throw new BadParam(`${k} must be a pixel of the map (0..${max - 1})`);
        return v;
      };
      const i = pixel("i", width), j = pixel("j", height);
      const time = timeParam(query);
      const elevation = one(query, "elevation");
      if (elevation !== undefined && elevation !== "" && !(/^-?\d{1,7}(\.\d{1,6})?$/.test(elevation))) throw new BadParam("elevation must be a number");
      const style = styleParam(query, t);
      const params = new URLSearchParams({
        service: "WMS", request: "GetFeatureInfo", version: "1.3.0",
        layers: t.layer!.name, query_layers: t.layer!.name, styles: style, crs: "EPSG:3857",
        bbox: fmtBbox(bbox), width: String(width), height: String(height), i, j,
        format: "image/png", info_format: "application/json",
      });
      if (time !== undefined) params.set("time", isoOf(time.getTime()));
      if (elevation !== undefined && elevation !== "") params.set("elevation", elevation);
      const u = await fetchUpstream(t.base, "/wms", params);
      if (!("bytes" in u) || u.status !== 200) return serverError(reply, u);
      try {
        return { info: JSON.parse(u.bytes.toString("utf8")) as JsonValue } satisfies PreviewFeatureInfoDto;
      } catch {
        return serverError(reply, u);
      }
    }),
  );

  // Press product browser: a PNG of the product at the time (absent: the server's default, the latest data),
  // kept by file, file hash and hour; at most THUMBNAIL_RENDERS renders upstream at a time.
  const thumbnails = new ThumbnailCache(opts.thumbnailDir ?? thumbnailDir(process.env));
  thumbnails.prune(THUMBNAIL_MAX_AGE_MS);
  const renders = new Limiter(THUMBNAIL_RENDERS);
  app.get(
    "/api/press/thumbnail",
    guarded(async (query, reply) => {
      const t = target(query, reply);
      if ("sent" in t) return t.sent;
      if (t.p.root !== "dali") throw new BadParam("Thumbnails are for Dali press products");
      const time = timeParam(query);
      const refresh = one(query, "refresh") === "1";
      let bytes: Buffer;
      try { bytes = readFileSync(t.abs); } catch { return reply.code(404).send({ error: "Product not found" }); }
      const key = thumbnails.key(t.rel, sha256(bytes), time);
      const cached = refresh ? undefined : thumbnails.get(key);
      const answer = cached ?? (await renders.run(async () => {
        const params = new URLSearchParams({ customer: t.p.customer, product: t.p.name, type: "png" });
        if (time !== undefined) params.set("time", daliTime(time));
        const u = await fetchUpstream(t.base, "/dali", params);
        if (isImage(u, ["image/png"])) { thumbnails.putPng(key, u.bytes); return { png: u.bytes }; }
        const error = { error: "server" as const, status: u.status, text: errorText(u) };
        // an answer of the server is remembered for a while; no answer (a restarting server, a timeout) is not
        if (u.status > 0) thumbnails.putError(key, error);
        return { error };
      }));
      if ("png" in answer) return reply.code(200).headers(IMAGE_HEADERS).type("image/png").send(answer.png);
      return reply.code(502).send(answer.error satisfies PreviewErrorDto);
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
      // 4xx (and a 200 that is no image): the server has no legend; no answer or 5xx: a server error
      const status: number = u.status;
      return status === 0 || status >= 500 ? serverError(reply, u) : serverError(reply, u, 404, "no-legend");
    }),
  );

  // Display mode: the layers of the server a background or foreground can be (its OSM basemaps first), and a
  // plain GetMap of one of them. Only listed layers and their listed styles are passed on: no open proxy.
  /** The server's layers (all of them, the basemap namespace's added), or the failed answer. */
  const serverLayers = async (base: string, stale = false): Promise<{ ok: true; all: Map<string, LayerCaps>; basemaps: Map<string, LayerCaps> } | { ok: false; upstream: Upstream }> => {
    const get = stale ? capabilitiesNow : capabilities;
    const [all, ns] = await Promise.all([get(base), get(base, "basemap")]);
    if (!all.ok) return { ok: false, upstream: all.upstream };
    // a server that does not know namespace= answers all its layers: the basemaps are found among them either way
    const basemaps = ns.ok ? ns.layers : new Map<string, LayerCaps>();
    const merged = new Map(all.layers);
    for (const [k, v] of basemaps) if (!merged.has(k)) merged.set(k, v);
    return { ok: true, all: merged, basemaps };
  };

  app.get(
    "/api/preview/basemaps",
    guarded(async (query, reply) => {
      const s = serverOf(query, reply);
      if ("sent" in s) return s.sent;
      const r = await serverLayers(s.base);
      if (!r.ok) return serverError(reply, r.upstream);
      const layers = [...r.all.values()]
        .map((l) => ({ name: l.name, ...(l.title ? { title: l.title } : {}), ...(l.styles.length > 0 ? { styles: l.styles.map((x) => x.name) } : {}), ...(l.times ? { time: true as const } : {}) }))
        .sort((a, b) => byteOrder(a.name, b.name));
      return { styles: basemapStyles(r.basemaps.size > 0 ? r.basemaps.values() : r.all.values()), layers } satisfies PreviewBasemapsDto;
    }),
  );

  app.get(
    "/api/preview/basemap",
    guarded(async (query, reply) => {
      const s = serverOf(query, reply);
      if ("sent" in s) return s.sent;
      const name = one(query, "layer");
      if (name === undefined || name === "") throw new BadParam("layer is required");
      const bbox = bboxParam(query);
      if (bbox === undefined) throw new BadParam("bbox is required");
      const width = intParam(query, "width", 512);
      const height = intParam(query, "height", 512);
      const time = timeParam(query);
      // a tile is checked against the last listing while an expired one is asked again (no stall every 30 s)
      const r = await serverLayers(s.base, true);
      if (!r.ok) return serverError(reply, r.upstream);
      const l = r.all.get(name);
      if (l === undefined) return reply.code(404).send({ error: "No such layer on the server" });
      const style = one(query, "style") ?? "";
      if (style !== "" && !l.styles.some((x) => x.name === style)) throw new BadParam("No such style of the layer");
      const params = new URLSearchParams({
        service: "WMS", request: "GetMap", version: "1.3.0", layers: name, styles: style, crs: "EPSG:3857",
        bbox: fmtBbox(fitAspect(bbox, width, height)), width: String(width), height: String(height), format: "image/png", transparent: "true",
      });
      // only a time the layer lists: otherwise its own default (a background of another period, or without times)
      if (time !== undefined && l.times?.includes(isoOf(time.getTime()))) params.set("time", isoOf(time.getTime()));
      const u = await fetchUpstream(s.base, "/wms", params);
      return isImage(u, ["image/png"]) ? sendImage(reply, u) : serverError(reply, u);
    }),
  );

  app.get(
    "/api/preview/options",
    guarded(async (query, reply) => {
      const t = target(query, reply);
      if ("sent" in t) return t.sent;
      const compare = compareBase !== undefined && one(query, "server") !== "compare" ? { compare: new URL(compareBase).host } : {};
      if (t.p.root !== "wms") return { listed: false, note: DALI_NOTE, sizeControls: false, stages: stagesOf(t), ...compare } satisfies PreviewOptionsDto;
      const caps = await capabilities(t.base);
      if (!caps.ok) return serverError(reply, caps.upstream);
      const l = caps.layers.get(t.layer!.name);
      const own = productStyles(t);
      // the box the map shows by default (as mapBbox, before fitting it to an image): the Display mode's first view
      const area = l?.bbox3857 ?? productBbox(t.layer!.root) ?? EUROPE_3857;
      const base = { sizeControls: true, stages: stagesOf(t), area, ...compare };
      if (l === undefined) {
        const note = unlistedNote({ ageMs: ageOf(t.abs), managed: smartmet.managed(), errors: smartmet.status().errors, product: t.rel, layer: t.layer!.name });
        return { listed: false, note: sanitize(note), ...(own.length > 0 ? { styles: own } : {}), ...base } satisfies PreviewOptionsDto;
      }
      // Only styles the map route accepts: "default" and the product's own (the server's titles kept).
      const known = new Set(["default", ...own.map((x) => x.name)]);
      const styles = l.styles.filter((x) => known.has(x.name));
      const unknown = l.styles.filter((x) => !known.has(x.name)).map((x) => x.name);
      return {
        listed: true,
        ...(l.times !== undefined ? { times: l.times } : {}),
        ...(l.defaultTime !== undefined ? { defaultTime: l.defaultTime } : {}),
        ...(l.elevations !== undefined ? { elevations: l.elevations } : {}),
        ...(styles.length > 0 ? { styles } : {}),
        ...(unknown.length > 0 ? { note: `The server also lists style${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")}, not found in the product as the editor reads it; left out.` } : {}),
        ...base,
      } satisfies PreviewOptionsDto;
    }),
  );

  app.get(
    "/api/preview/capabilities",
    guarded(async (query, reply) => {
      const t = target(query, reply);
      if ("sent" in t) return t.sent;
      if (t.p.root !== "wms") throw new BadParam("Dali products are not in any capabilities");
      const product = t.layer!.root === undefined ? undefined : toJson(t.layer!.root);
      const meta = productMeta(product);
      const caps = await capabilities(t.base);
      if (!caps.ok) return serverError(reply, caps.upstream);
      const l = caps.layers.get(t.layer!.name);
      if (l === undefined) {
        const note = meta.hidden ? "The product is hidden (hidden: true): the server leaves it out of GetCapabilities on purpose; GetMap still draws it."
          : unlistedNote({ ageMs: ageOf(t.abs), managed: smartmet.managed(), errors: smartmet.status().errors, product: t.rel, layer: t.layer!.name });
        return { listed: false, note: sanitize(note), product: meta, checks: [] } satisfies PreviewCapabilitiesDto;
      }
      return { listed: true, layer: l.info, product: meta, checks: capabilitiesChecks(l.info, product, Date.now()) } satisfies PreviewCapabilitiesDto;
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
      const stages = stagesOf(t);
      if (!stages.includes(stage)) {
        throw new BadParam("A layer of a product with variants compares only at stage 4: the server applies the variant at every stage, the editor only on the resolved layer");
      }
      const notes: string[] = [];

      let u: Upstream;
      let core: JsonValue | undefined;
      if (t.p.root === "dali") {
        const q = cnfQuery(t.p, undefined, stage);
        u = await fetchUpstream(t.base, q.path, q.params);
        const r = resolveProduct(co, t.p, { stage });
        core = r.root === undefined ? undefined : toJson(r.root);
      } else {
        // WMS GetMap stages: 1 parsed (core 1 and 2: no query-string references), 2 includes, 3 ref: paths.
        const q = cnfQuery(t.p, t.layer, stage);
        u = await fetchUpstream(t.base, q.path, q.params);
        if (stage === 4) core = t.layer!.root === undefined ? undefined : toJson(t.layer!.root);
        else {
          const r = resolveProduct(co, t.p, { stage });
          core = r.root === undefined ? undefined : toJson(r.root);
          // apply_variant removes the (null) variants member at every stage
          if (core !== undefined && isObject(core)) delete core.variants;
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
        stages,
        differences,
        ...(notes.length > 0 ? { notes } : {}),
      } satisfies PreviewCnfDto;
    }),
  );
}

/**
 * GET <base><path>?<params>: the answer (any status, at most `maxBytes`), or no answer (status 0). Redirects
 * are never followed; `signal` aborts it as a timeout does.
 */
export async function fetchUpstreamWith(
  base: string,
  path: "/wms" | "/dali" | "/admin",
  params: URLSearchParams,
  o: { timeoutMs: number; maxBytes: number; signal?: AbortSignal },
): Promise<Upstream> {
  const { timeoutMs, maxBytes } = o;
  const url = `${base}${path}?${params.toString()}`;
  try {
    const signals = [AbortSignal.timeout(timeoutMs), ...(o.signal !== undefined ? [o.signal] : [])];
    const res = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.any(signals) });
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
    const code = cause?.code ?? cause?.message ?? e.message;
    const tls = /CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)/i.test(code)
      ? " (the server's certificate is not trusted by Node: start the editor with NODE_USE_SYSTEM_CA=1, or NODE_EXTRA_CA_CERTS=<the CA's .pem>)" : "";
    return { status: 0, error: `cannot reach the server: ${code}${tls}` };
  }
}

/**
 * The upstream query of the server's resolution (`cnf`) of a product at core stage 1..4: Dali
 * `type=cnf&stage=<stage>`; WMS GetMap `format=cnf` at the WMS stage (one lower from 2 on), with the
 * product's own box (the box does not change the JSON before the last stage).
 */
export function cnfQuery(p: ProductRef, layer: { name: string; root?: RNode | undefined } | undefined, stage: 1 | 2 | 3 | 4): { path: "/wms" | "/dali"; params: URLSearchParams } {
  if (p.root !== "wms" || layer === undefined) {
    return { path: "/dali", params: new URLSearchParams({ customer: p.customer, product: p.name, type: "cnf", stage: String(stage) }) };
  }
  const bbox = fitAspect(productBbox(layer.root) ?? EUROPE_3857, DEFAULT_WIDTH, DEFAULT_HEIGHT);
  const params = new URLSearchParams({
    service: "WMS",
    request: "GetMap",
    version: "1.3.0",
    layers: layer.name,
    styles: "",
    crs: "EPSG:3857",
    bbox: fmtBbox(bbox),
    width: String(DEFAULT_WIDTH),
    height: String(DEFAULT_HEIGHT),
    format: "cnf",
    stage: String(Math.max(1, stage - 1)),
  });
  return { path: "/wms", params };
}

const sizeText = (n: number) => (n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MB` : `${Math.round(n / 1024)} kB`);

/** Dali's runtime parameter: YYYYMMDDTHHMM in UTC. */
function runtimeOf(d: Date): string {
  const iso = d.toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}

/** Dali's time parameter: YYYYMMDDHHMI in UTC. */
const SUBST_KEY = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;
const MAX_SUBST = 64 * 1024;

/**
 * The `subst` parameter: a JSON object {"<qid>.<member>": value} of Dali substitutions, as [name, JSON text]. Keys
 * name a member of a qid (never a plain request parameter); no value may be an include (json:, ref:).
 */
export function substitutions(text: string | undefined): [string, string][] {
  if (text === undefined || text === "") return [];
  if (text.length > MAX_SUBST) throw new BadParam("subst is too large");
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new BadParam("subst must be a JSON object"); }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new BadParam("subst must be a JSON object");
  const out: [string, string][] = [];
  for (const [k, x] of Object.entries(v)) {
    if (!SUBST_KEY.test(k)) throw new BadParam(`Bad subst key ${k}`);
    const json = JSON.stringify(x);
    if (/"(json|ref):/.test(json)) throw new BadParam("subst values cannot include files");
    out.push([k, json]);
  }
  return out;
}

function daliTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}
