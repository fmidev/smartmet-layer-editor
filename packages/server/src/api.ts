// The HTTP API and the mapping of core's results to DTOs. Core reports absolute paths everywhere;
// every one is made checkout-relative here, and file references that are not below the checkout
// are dropped rather than sent. The POST routes (edit, undo, redo) hand over to write.ts's Editor.
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  blockingRefs,
  decodeUtf8,
  expandWmsLayers,
  formatCompactMapped,
  formatResolved,
  listCustomers,
  listLayerFiles,
  listProducts,
  listResourceFiles,
  layersDir,
  locatePath,
  looksValidFilename,
  parseJsonDoc,
  GRIDDING_DIR,
  listGriddedProducers,
  readGriddedProducer,
  productDependents,
  productOutline,
  readTextFile,
  resolveJsonInclude,
  resolveProduct,
  rootDir,
  toJson,
  validateProduct,
  wmsLayerName,
  type Checkout,
  type CheckoutIndex,
  type Issue,
  type JsonPath,
  type JsonValue,
  type LayerOp,
  type OutlineNode,
  type Origin,
  type ProductRef,
  type RNode,
  type RootKind,
} from "@smartmet-layer-editor/core";
import type {
  DependentsDto,
  EventDto,
  FileDto,
  HistoryDto,
  IncludesDto,
  IncludeCandidate,
  IssueDto,
  LayerDto,
  OutlineDto,
  ProblemsDto,
  ProductDto,
  ProductEntry,
  RelPath,
  SmartmetStatusDto,
  ResolvedText,
  SearchDto,
  SourceRef,
  StatusDto,
  TreeDto,
} from "./dto.js";
import { registerGitApi, type GitService } from "./git.js";
import { registerLintApi } from "./lint.js";
import { toAbs, toRel } from "./paths.js";
import type { CheckoutState } from "./state.js";
import { registerPreviewApi, type PreviewOptions } from "./preview.js";
import { registerRefactorApi, type RefactorOptions } from "./refactor.js";
import { registerScaleApi } from "./scale.js";
import { registerSmoothingApi } from "./smoothing.js";
import { registerPressApi } from "./press.js";
import { registerEffectsApi } from "./effects.js";
import { registerFontsApi } from "./fonts.js";
import type { SmartmetManager } from "./smartmetd.js";
import { sha256, type Editor, type Outcome } from "./write.js";

/** Files larger than this are not sent (FileDto.tooLarge). */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const PING_MS = 25_000;
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_SEARCH_LIMIT = 500;
const MAX_INCLUDES = 300;

/** Path and message mapping for one checkout. */
function mapper(co: Checkout) {
  const rel = (abs: string): RelPath | undefined => {
    try {
      return toRel(co, abs);
    } catch {
      return undefined;
    }
  };
  // Messages quote file names (e.g. "File '/…/x.json' is missing"): shown relative.
  const message = (m: string) => m.split(`${co.path}/`).join("").split(co.path).join(".");
  const issue = (i: Issue): IssueDto => {
    const file = i.file === undefined ? undefined : rel(i.file);
    return {
      severity: i.severity,
      code: i.code,
      message: message(i.message),
      ...(file !== undefined ? { file } : {}),
      ...(i.path !== undefined ? { path: i.path } : {}),
      ...(i.line !== undefined ? { line: i.line } : {}),
    };
  };
  const entry = (p: ProductRef, index: CheckoutIndex | undefined): ProductEntry => {
    const e: ProductEntry = { file: toRel(co, p.file), name: p.name };
    if (p.layerName !== undefined) e.layerName = p.layerName;
    if (index !== undefined) {
      const pp = index.problemsOf(p.file);
      e.errors = pp?.errors ?? 0;
      e.warnings = pp?.warnings ?? 0;
    }
    return e;
  };
  return { rel, message, issue, entry };
}

/** Line lookup for origins, reading each file once (per request). */
function lineFinder(co: Checkout) {
  const starts = new Map<string, number[] | undefined>();
  return (file: string, offset: number): number | undefined => {
    if (!starts.has(file)) {
      const text = co.fs.readText(file);
      let s: number[] | undefined;
      if (text !== undefined) {
        s = [];
        for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) s.push(i);
      }
      starts.set(file, s);
    }
    const nl = starts.get(file);
    if (nl === undefined) return undefined;
    // 1 + the number of newlines before offset (offsetToLine).
    let lo = 0;
    let hi = nl.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nl[mid] < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
}

/** The product a checkout-relative path names: <root>/customers/<c>/products/…/<name>.json. */
function productAt(co: Checkout, rel: RelPath, abs: string): ProductRef | undefined {
  const segs = rel.split("/");
  if (segs.length < 5 || segs[1] !== "customers" || segs[3] !== "products") return undefined;
  if (!looksValidFilename(segs[segs.length - 1]) || !co.fs.isFile(abs)) return undefined;
  const root = segs[0] as RootKind;
  const customer = segs[2];
  const name = segs.slice(4).join("/").slice(0, -".json".length);
  return { root, customer, file: abs, name, ...(root === "wms" ? { layerName: wmsLayerName(customer, name) } : {}) };
}

/** Every `key` ("qid" or "id") string member below `n`. */
function collectStrings(n: RNode, key: string, out: Set<string>): void {
  if (n.kind === "array") n.items.forEach((x) => collectStrings(x, key, out));
  else if (n.kind === "object") {
    for (const [k, x] of n.entries) {
      if (k === key && x.kind === "scalar" && typeof x.value === "string") out.add(x.value);
      else collectStrings(x, key, out);
    }
  }
}

/** A JSON-encoded JsonPath query parameter, or undefined. */
function pathParam(v: unknown): JsonPath | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const p: unknown = JSON.parse(v);
    return Array.isArray(p) && p.every((s) => typeof s === "string" || (typeof s === "number" && Number.isInteger(s) && s >= 0)) ? (p as JsonPath) : undefined;
  } catch {
    return undefined;
  }
}

function fileKind(rel: RelPath): FileDto["kind"] {
  const m = /\.([^./]+)$/.exec(rel);
  const ext = m?.[1].toLowerCase();
  return ext === "json" || ext === "css" || ext === "svg" ? ext : "other";
}

export function registerApi(
  app: FastifyInstance,
  co: Checkout,
  state: CheckoutState,
  editor: Editor,
  smartmet: SmartmetManager,
  git: GitService,
  preview: PreviewOptions = {},
  refactor: RefactorOptions = {},
): void {
  const m = mapper(co);

  /** The absolute path of the `file` query parameter, or a 400 reply. */
  const fileParam = (query: unknown, reply: FastifyReply): { rel: RelPath; abs: string } | undefined => {
    const rel = (query as { file?: unknown }).file;
    const abs = typeof rel === "string" ? toAbs(co, rel) : undefined;
    if (typeof rel !== "string" || abs === undefined) {
      void reply.code(400).send({ error: "Bad file parameter" });
      return undefined;
    }
    return { rel, abs };
  };
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "Not found" });

  app.get("/api/status", async (): Promise<StatusDto> => ({ checkout: co.path, roots: co.roots, index: state.status(), smartmet: smartmet.status() }));
  app.get("/api/smartmet", async (): Promise<SmartmetStatusDto> => smartmet.status());
  // Restarts a managed server; the answer comes at once (202), the outcome as smartmet events.
  app.post("/api/smartmet/restart", async (_request, reply) => {
    if (!smartmet.managed()) return reply.code(409).send({ error: "not-managed" });
    void smartmet.restart();
    return reply.code(202).send(smartmet.status());
  });

  app.get("/api/tree", async (): Promise<TreeDto> => {
    const index = state.index();
    const rels = (files: string[]) => files.map((f) => toRel(co, f));
    const gridding = [...listGriddedProducers(co).values()].map((p) => toRel(co, p.file)).sort();
    return {
      checkout: co.path,
      ...(gridding.length > 0 ? { gridding } : {}),
      roots: co.roots.map((root) => ({
        root,
        resources: rels(listResourceFiles(co, root)),
        customers: listCustomers(co, root).map((name) => ({
          name,
          products: listProducts(co, root, name).map((p) => m.entry(p, index)),
          layerFiles: rels(listLayerFiles(co, root, name)),
        })),
      })),
    };
  });

  app.get("/api/product", async (request, reply) => {
    const f = fileParam(request.query, reply);
    if (f === undefined) return reply;
    const p = productAt(co, f.rel, f.abs);
    if (p === undefined) return notFound(reply);

    const lineOf = lineFinder(co);
    const source = (o: Origin): SourceRef | undefined => {
      const file = m.rel(o.file);
      if (file === undefined) return undefined;
      const line = o.offset !== undefined ? lineOf(o.file, o.offset) : undefined;
      return { file, ...(line !== undefined ? { line } : {}), ...(o.via !== undefined ? { via: o.via } : {}) };
    };
    // An origin outside the checkout cannot occur with the confined Fs; point at the product then.
    const productSource: SourceRef = { file: f.rel };

    const layer = (index: number, name: string | undefined, title: JsonValue | undefined, root: RNode | undefined): LayerDto => {
      const dto: LayerDto = { index, ...(name !== undefined ? { name } : {}), ...(title !== undefined ? { title } : {}), outline: [] };
      if (root === undefined) return dto;
      const r = formatResolved(root);
      const resolved: ResolvedText = { text: r.text, spans: [] };
      const spanOf = new Map<string, [number, number]>();
      for (const s of r.spans) {
        const key = JSON.stringify(s.path);
        if (!spanOf.has(key)) spanOf.set(key, [s.from, s.to]);
        const src = source(s.origin);
        if (src !== undefined) resolved.spans.push({ from: s.from, to: s.to, source: src });
      }
      const outline = (n: OutlineNode, ancestorsInFile: boolean): OutlineDto => {
        const span = spanOf.get(JSON.stringify(n.path));
        const o = n.origin;
        const inFile = ancestorsInFile && o.file === p.file && o.via === undefined && JSON.stringify(o.path) === JSON.stringify(n.path);
        return {
          kind: n.kind,
          path: n.path,
          ...(n.layerType !== undefined ? { layerType: n.layerType } : {}),
          ...(n.tag !== undefined ? { tag: n.tag } : {}),
          ...(n.qid !== undefined ? { qid: n.qid } : {}),
          ...(n.parameter !== undefined ? { parameter: n.parameter } : {}),
          source: source(n.origin) ?? productSource,
          ...(span !== undefined ? { span } : {}),
          inFile,
          children: n.children.map((c) => outline(c, inFile)),
        };
      };
      dto.resolved = resolved;
      dto.outline = productOutline(root).map((n) => outline(n, true));
      collectStrings(root, "qid", qids);
      collectStrings(root, "id", ids);
      return dto;
    };

    let hasVariants = false;
    const layers: LayerDto[] = [];
    const qids = new Set<string>();
    const ids = new Set<string>();
    if (p.root === "wms") {
      const w = expandWmsLayers(co, p);
      hasVariants = w.hasVariants;
      for (const v of w.layers) layers.push(layer(v.index, v.name, v.title, v.root));
    } else {
      const r = resolveProduct(co, p);
      const title = r.root?.kind === "object" ? r.root.entries.get("title") : undefined;
      layers.push(layer(0, undefined, title === undefined ? undefined : toJson(title), r.root));
    }

    const issues = validateProduct(co, p);
    const bytes = co.fs.readBytes?.(p.file);
    const text = bytes === undefined ? undefined : decodeUtf8(bytes);
    if (text === undefined) {
      // validateProduct reports an unreadable product file already; make sure the reason is shown.
      const read: Issue[] = [];
      readTextFile(co.fs, p.file, read);
      for (const i of read) if (!issues.some((j) => j.code === i.code && j.file === i.file)) issues.push(i);
    }
    const dto: ProductDto = {
      product: { ...m.entry(p, state.index()), root: p.root, customer: p.customer },
      raw: text === undefined ? { text: "", sourceLines: [] } : formatCompactMapped(text),
      ...(text !== undefined ? { text } : {}),
      ...(bytes !== undefined ? { hash: sha256(bytes) } : {}),
      qids: [...qids],
      ids: [...ids],
      hasVariants,
      layers,
      issues: issues.map(m.issue),
    };
    return dto;
  });

  app.get("/api/file", async (request, reply) => {
    const f = fileParam(request.query, reply);
    if (f === undefined) return reply;
    if (!co.fs.isFile(f.abs)) return notFound(reply);
    const dto: FileDto = { file: f.rel, kind: fileKind(f.rel), issues: [] };
    const bytes = co.fs.readBytes?.(f.abs);
    if (bytes === undefined) return notFound(reply);
    dto.hash = sha256(bytes);
    if (bytes.length > MAX_FILE_BYTES) dto.tooLarge = true;
    else {
      const issues: Issue[] = [];
      const text = decodeUtf8(bytes) ?? readTextFile(co.fs, f.abs, issues);
      if (text !== undefined) {
        dto.text = text;
        if (dto.kind === "json") {
          dto.compact = formatCompactMapped(text);
          // A definition file of a gridded producer is checked as the WMS plugin reads it
          if (f.rel.startsWith(`${GRIDDING_DIR}/`)) issues.push(...readGriddedProducer(co, f.abs).issues);
          else issues.push(...parseJsonDoc(text, f.abs).issues);
        }
      }
      dto.issues = issues.map(m.issue);
    }
    const index = state.index();
    if (index !== undefined) {
      dto.usedBy = index.usage.usedBy(f.abs).map((p) => m.entry(p, index));
      const group = index.usage.duplicates().find((g) => g.includes(f.abs)) ?? [];
      dto.duplicates = group.filter((g) => g !== f.abs).flatMap((g) => m.rel(g) ?? []);
    }
    return dto;
  });

  /**
   * Candidates for a `json:` value typed in `product`, in the server's lookup order (the customer's
   * layers directory, then the root's resources/layers and resources). `picked` marks the file the
   * server's lookup lands on for that name.
   */
  app.get("/api/includes", async (request, reply): Promise<IncludesDto | FastifyReply> => {
    const { product, prefix } = request.query as { product?: unknown; prefix?: unknown };
    const abs = typeof product === "string" ? toAbs(co, product) : undefined;
    const p = typeof product === "string" && abs !== undefined ? productAt(co, product, abs) : undefined;
    if (p === undefined) return notFound(reply);
    const typed = typeof prefix === "string" ? prefix : "";
    const root = rootDir(co, p.root);
    const layers = layersDir(co, p.root, p.customer);
    // Lookup order for a relative name: the customer's layers directory, the root, resources/layers, resources;
    // for a name with a leading "/": the root, resources/layers, resources.
    const files = [...listLayerFiles(co, p.root, p.customer), ...listResourceFiles(co, p.root)].filter((f) => f.endsWith(".json"));
    const bases = [
      { dir: layers, lead: "" },
      { dir: root, lead: "" },
      { dir: `${root}/resources/layers`, lead: "" },
      { dir: `${root}/resources`, lead: "" },
      { dir: root, lead: "/" },
      { dir: `${root}/resources/layers`, lead: "/" },
      { dir: `${root}/resources`, lead: "/" },
    ];
    const seen = new Set<string>();
    const out: IncludeCandidate[] = [];
    for (const d of bases) {
      for (const f of files) {
        if (!f.startsWith(`${d.dir}/`)) continue;
        const name = d.lead + f.slice(d.dir.length + 1);
        if (!name.startsWith(typed) || seen.has(`${name}\0${f}`)) continue;
        seen.add(`${name}\0${f}`);
        const file = m.rel(f);
        if (file === undefined) continue;
        if (out.length >= MAX_INCLUDES) return { candidates: out, truncated: true };
        out.push({ name, file, picked: resolveJsonInclude(co.fs, root, `${layers}/`, name).file === f });
      }
    }
    return { candidates: out };
  });

  app.get("/api/dependents", async (request, reply): Promise<DependentsDto | FastifyReply> => {
    const qs = request.query as { product?: unknown; path?: unknown; op?: unknown; to?: unknown; index?: unknown };
    const abs = typeof qs.product === "string" ? toAbs(co, qs.product) : undefined;
    const p = typeof qs.product === "string" && abs !== undefined ? productAt(co, qs.product, abs) : undefined;
    if (p === undefined) return notFound(reply);
    const bad = () => reply.code(400).send({ error: "Bad dependents parameters" });
    const path = pathParam(qs.path);
    const kind = qs.op ?? "delete";
    if (path === undefined || typeof path[path.length - 1] !== "number" || (kind !== "delete" && kind !== "move" && kind !== "insert")) return bad();
    const to = qs.to === undefined ? path.slice(0, -1) : pathParam(qs.to);
    const index = typeof qs.index === "string" && /^\d+$/.test(qs.index) ? Number(qs.index) : undefined;
    if (to === undefined || (qs.index !== undefined && index === undefined) || (kind === "move" && index === undefined)) return bad();
    const op: LayerOp =
      kind === "delete" ? { kind } : kind === "move" ? { kind, toParent: to, toIndex: index! } : { kind, parent: to, index: index ?? (path[path.length - 1] as number) + 1 };

    const d = productDependents(co, p, path, op);
    const lineOf = lineFinder(co);
    const productText = co.fs.readText(p.file);
    const productDoc = productText === undefined ? undefined : parseJsonDoc(productText);
    // A file and line for a core location: from the offset, else (the product's own values) from the path.
    const where = (file: string | undefined, offset: number | undefined, at: JsonPath | undefined): { file?: RelPath; line?: number } => {
      const f = file === undefined ? undefined : m.rel(file);
      if (f === undefined || file === undefined) return {};
      const line = offset !== undefined ? lineOf(file, offset) : file === p.file && at !== undefined && productDoc !== undefined ? locatePath(productDoc, at)?.line : undefined;
      return { file: f, ...(line !== undefined ? { line } : {}) };
    };
    const dto: DependentsDto = {
      ids: d.ids.map(({ id, users }) => ({ id, users: users.map((u) => ({ ...where(u.file, u.offset, u.path), path: u.path, attr: u.attr })) })),
      refs: d.refs.flatMap((r) => {
        const w = where(r.file, r.offset, r.at);
        return w.file === undefined ? [] : [{ ref: r.ref, at: r.at, file: w.file, ...(w.line !== undefined ? { line: w.line } : {}), effect: r.effect, blocks: r.blocks, ...(r.via !== undefined ? { via: r.via } : {}) }];
      }),
      qidUsers: d.qidUsers.map((u) => ({ qid: u.qid, kind: u.kind, where: u.where, ...where(u.file, u.offset, u.at) })),
      copiedIds: d.copiedIds.map((c) => ({ id: c.id, ...where(c.file, c.offset, undefined), ...(c.via !== undefined ? { via: c.via } : {}) })),
    };
    const blocking = blockingRefs(d);
    if (blocking.length > 0) {
      const r = dto.refs.find((x) => x.ref === blocking[0].ref && JSON.stringify(x.at) === JSON.stringify(blocking[0].at));
      const loc = r === undefined ? "" : ` in ${r.file}${r.line !== undefined ? `:${r.line}` : ""}`;
      const verb = op.kind === "delete" ? "Deleting this layer" : op.kind === "move" ? "Moving this layer" : "Adding a layer here";
      const more = blocking.length > 1 ? ` (and ${blocking.length - 1} more)` : "";
      dto.blocked = `${verb} would make "${blocking[0].ref}"${loc}${more} point to a different node; change the ref first`;
    }
    return dto;
  });

  app.get("/api/search", async (request): Promise<SearchDto> => {
    const { q, limit } = request.query as { q?: unknown; limit?: unknown };
    const indexing = state.status().state === "building";
    const index = state.index();
    if (index === undefined || typeof q !== "string") return { hits: [], indexing };
    const n = typeof limit === "string" && /^\d+$/.test(limit) ? Math.min(Math.max(1, Number(limit)), MAX_SEARCH_LIMIT) : DEFAULT_SEARCH_LIMIT;
    const hits = index.search(q, n).map(({ file, ...h }) => {
      const r = file === undefined ? undefined : m.rel(file);
      return { ...h, ...(r !== undefined ? { file: r } : {}) };
    });
    return { hits, indexing };
  });

  app.get("/api/problems", async (): Promise<ProblemsDto> => {
    const st = state.status().state;
    const indexing = st === "building";
    const index = state.index();
    const products = (index?.problems() ?? []).map((pp) => ({
      ...m.entry(pp.product, index),
      root: pp.product.root,
      customer: pp.product.customer,
      infos: pp.infos,
      codes: pp.codes,
      ...(pp.failure !== undefined ? { failure: m.message(pp.failure) } : {}),
    }));
    return { products, indexing, ...(indexing && index !== undefined ? { updating: true as const } : {}), ...(st === "failed" ? { failed: true as const } : {}) };
  });

  const helpers = { rel: m.rel, message: m.message, issue: m.issue, entry: m.entry, lineFinder: () => lineFinder(co), productAt: (rel: string, abs: string) => productAt(co, rel, abs) };
  registerScaleApi(app, co, state, editor, helpers);
  registerSmoothingApi(app, co, state, helpers);
  registerPressApi(app, co);
  registerEffectsApi(app, co);
  registerFontsApi(app);

  registerPreviewApi(app, co, smartmet, (rel, abs) => productAt(co, rel, abs), preview);

  registerRefactorApi(app, co, state, editor, smartmet, refactor);

  registerGitApi(app, git);
  registerLintApi(app, co, git);

  const answer = (reply: FastifyReply, o: Outcome) => reply.code(o.status).send(o.body);
  app.post("/api/edit", async (request, reply) => answer(reply, await editor.edit(request.body)));
  app.post("/api/edit/preview", async (request, reply) => answer(reply, await editor.previewEdit(request.body)));
  app.post("/api/undo", async (request, reply) => answer(reply, await editor.undo(request.body)));
  app.post("/api/redo", async (request, reply) => answer(reply, await editor.redo(request.body)));
  app.get("/api/history", async (): Promise<HistoryDto> => editor.history.dto());

  // Server-sent events: one `data:` line per EventDto, a comment ping every 25 s.
  const streams = new Set<() => void>();
  app.get("/api/events", (_request, reply) => {
    const stream = new Readable({ read() {} });
    const send = (e: EventDto) => void stream.push(`data: ${JSON.stringify(e)}\n\n`);
    const unsubscribeIndex = state.subscribe(send);
    // Without log and errors (GET /api/smartmet has them): a state change stays a small event.
    const unsubscribeSmartmet = smartmet.onChange(({ log: _log, errors: _errors, ...status }) => send({ type: "smartmet", status }));
    const unsubscribeGit = git.onChange((status) => send({ type: "git", status }));
    const unsubscribe = () => {
      unsubscribeIndex();
      unsubscribeSmartmet();
      unsubscribeGit();
    };
    const ping = setInterval(() => stream.push(": ping\n\n"), PING_MS);
    const end = () => {
      if (!streams.delete(end)) return;
      clearInterval(ping);
      unsubscribe();
      stream.push(null);
    };
    streams.add(end);
    reply.raw.on("close", end);
    // An opening comment so the response headers go out at once.
    stream.push(": connected\n\n");
    return reply.header("content-type", "text/event-stream; charset=utf-8").header("cache-control", "no-cache").send(stream);
  });
  app.addHook("preClose", async () => {
    for (const end of [...streams]) end();
  });
}
