// The smoothing of one isoband / isoline / isolabel layer over HTTP: GET /api/smoothing (SmoothingDto).
// Edits are plain /api/edit batches on the files the DTO names (one undo step each), computed in the
// UI with core's smoothingEdits from each setting's target.
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  checkLayerSettings,
  checkSmoothing,
  expandWmsLayers,
  metresPerPixel,
  readSmoothing,
  resolveProduct,
  SMOOTHING_SETTINGS,
  smoothingTarget,
  toJson,
  type Checkout,
  type Issue,
  type Origin,
  type ProductRef,
  type RNode,
  type RObject,
} from "@smartmet-layer-editor/core";
import type { RelPath, SmoothingDto, SmoothingSettingDto, SourceRef } from "./dto.js";
import { parseTarget, type ApiHelpers } from "./scale.js";
import { toAbs } from "./paths.js";
import type { CheckoutState } from "./state.js";
import { sha256 } from "./write.js";

class Answer extends Error {
  constructor(readonly status: number, readonly error: string) {
    super(error);
  }
}
const fail = (status: number, error: string): never => {
  throw new Answer(status, error);
};

/** The nodes from root down to the node at path, both included; undefined when the path leaves the tree. */
function chain(root: RNode, path: readonly (string | number)[]): RNode[] | undefined {
  const out: RNode[] = [root];
  let n: RNode | undefined = root;
  for (const s of path) {
    n = typeof s === "number" ? (n.kind === "array" ? n.items[s] : undefined) : n.kind === "object" ? n.entries.get(s) : undefined;
    if (n === undefined) return undefined;
    out.push(n);
  }
  return out;
}

/** The `source` the last node inherits: the nearest object on the chain that sets it (Properties). */
function inheritedSource(nodes: RNode[]): string | undefined {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    const s = n.kind === "object" ? n.entries.get("source") : undefined;
    if (s?.kind === "scalar" && typeof s.value === "string") return s.value;
  }
  return undefined;
}

/** The nearest value of `key` on the chain (the layer, then its views and the product). */
function inheritedNode(nodes: RNode[], key: string): RNode | undefined {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    const v = n.kind === "object" ? n.entries.get(key) : undefined;
    if (v !== undefined) return v;
  }
  return undefined;
}

/** The layer with only its type and smoothing settings, for checks limited to them. */
function smoothingOnly(layer: RObject): RObject {
  const entries = new Map<string, RNode>();
  for (const k of ["layer_type", ...SMOOTHING_SETTINGS]) {
    const n = layer.entries.get(k);
    if (n !== undefined) entries.set(k, n);
  }
  return { kind: "object", entries, origin: layer.origin };
}

export function registerSmoothingApi(app: FastifyInstance, co: Checkout, state: CheckoutState, h: ApiHelpers): void {
  const dto = (query: unknown): SmoothingDto => {
    const t = parseTarget(query, true);
    if (t === undefined || !("layer" in t)) return fail(400, "Bad smoothing parameters");
    const abs = toAbs(co, t.product);
    const p: ProductRef = (abs === undefined ? undefined : h.productAt(t.product, abs)) ?? fail(404, "Product not found");
    let root: RNode | undefined;
    if (p.root === "wms") {
      const layers = expandWmsLayers(co, p, t.variant === undefined ? {} : { only: t.variant }).layers;
      root = layers.find((l) => t.variant === undefined || l.index === t.variant)?.root;
    } else root = resolveProduct(co, p).root;
    const nodes = root === undefined ? undefined : chain(root, t.layer);
    const layer = nodes?.[nodes.length - 1];
    const s = layer === undefined ? undefined : readSmoothing(layer);
    if (nodes === undefined || layer?.kind !== "object" || s === undefined) return fail(404, "Not an isoband, isoline or isolabel layer");

    const lineOf = h.lineFinder();
    const source = (o: Origin): SourceRef => {
      const file = h.rel(o.file) ?? h.rel(p.file)!;
      const line = o.offset !== undefined && h.rel(o.file) !== undefined ? lineOf(o.file, o.offset) : undefined;
      return { file, ...(line !== undefined ? { line } : {}), ...(o.via !== undefined ? { via: o.via } : {}) };
    };
    // A layer copied by ref: is edited in its original; say so through `via` (a node on the chain).
    const copied = nodes.some((n) => n.origin.via === "ref");

    const files = new Set<string>();
    const settings = SMOOTHING_SETTINGS.map((setting): SmoothingSettingDto => {
      const cur = s.settings[setting];
      const tg = smoothingTarget(s, setting);
      const base: SmoothingSettingDto = {
        setting,
        ...(cur !== undefined ? { value: cur.value, source: source(cur.origin) } : {}),
      };
      if (!tg.ok) return { ...base, readOnly: tg.reason };
      const rel = h.rel(tg.file);
      if (rel === undefined) return { ...base, readOnly: "Written outside the checkout" };
      files.add(tg.file);
      const via = tg.via ?? (copied ? "ref" : undefined);
      return { ...base, target: { file: rel, path: tg.path, exists: tg.exists, ...(via !== undefined ? { via } : {}) } };
    });

    const inherited = inheritedSource(nodes);
    const only = smoothingOnly(layer);
    const issues: Issue[] = [...checkLayerSettings(only), ...checkSmoothing(only, inherited !== undefined ? { source: inherited } : {})];

    const hashes: Record<RelPath, string> = {};
    const usedBy: NonNullable<SmoothingDto["usedBy"]> = {};
    const index = state.index();
    for (const f of files) {
      const r = h.rel(f);
      const bytes = co.fs.readBytes?.(f);
      if (r === undefined || bytes === undefined) continue;
      hashes[r] = sha256(bytes);
      if (index !== undefined) usedBy[r] = index.usage.usedBy(f).map((u) => h.entry(u, index));
    }
    const str = (n: RNode | undefined) => (n?.kind === "scalar" && typeof n.value === "string" ? n.value : undefined);
    const parameter = str(layer.entries.get("parameter"));
    const producer = str(inheritedNode(nodes, "producer"));
    const projection = inheritedNode(nodes, "projection");
    const mpp = projection?.kind === "object" ? metresPerPixel(toJson(projection)) : undefined;
    return {
      layerType: s.layerType,
      product: h.rel(p.file)!,
      ...(parameter !== undefined ? { parameter } : {}),
      ...(producer !== undefined ? { producer } : {}),
      ...(mpp !== undefined && Number.isFinite(mpp) ? { metresPerPixel: mpp } : {}),
      ...(inherited !== undefined ? { source: inherited } : {}),
      layerSource: source(s.layerOrigin),
      settings,
      issues: issues.map(h.issue),
      hashes,
      ...(index !== undefined ? { usedBy } : {}),
    };
  };

  const run = (fn: () => unknown, reply: FastifyReply) => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof Answer) return reply.code(err.status).send({ error: err.error });
      throw err;
    }
  };

  app.get("/api/smoothing", async (request, reply) => run(() => dto(request.query), reply));
}
