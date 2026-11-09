// Suggestions, the duplication report and refactorings (spec §8): the routes over core's analysis
// (refactor/duplicates.ts), planners (refactor/actions.ts) and equivalence proof (refactor/proof.ts).
//
// - The report and the probe index come from CheckoutState's background analysis; the probe index is
//   used only when it was computed at the current change generation, else the proof resolves every
//   product of each touched root (slower, never unsound).
// - A preview plans, proves and keeps the plan (10 minutes, at most 20). Applying re-checks the base
//   hashes, re-plans (the plan must be the same), re-proves and writes the proven bytes as one undoable
//   batch (Editor.writeFiles), all inside the writer's queue.
// - With a SmartMet Server available, the server's GetCapabilities names, titles and abstracts and the
//   stage-4 cnf of the affected layers are recorded before applying and compared once the server has
//   picked the change up (§8.4); the result goes out as the SSE event `refactor-check`.
import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  affectedProducts,
  decodeUtf8,
  expandWmsLayers,
  parseJsonDoc,
  planConsolidate,
  planExtractInclude,
  planFiles,
  planMergeIntoVariants,
  planUseInclude,
  productRefOf,
  proveEquivalent,
  rankSavings,
  suggestionsFor,
  type Checkout,
  type JsonPath,
  type JsonValue,
  type PlanResult,
  type ProbeIndex,
  type ProductRef,
  type ProofResult,
  type RefactorPlan,
  type RNode,
} from "@smartmet-layer-editor/core";
import type {
  DuplicatesDto,
  EditResponse,
  ProofDto,
  RefactorCheckEvent,
  RefactorPreviewDto,
  RefactorRequest,
  RelPath,
  ServerCheckStatus,
  SuggestionDto,
  SuggestionsDto,
} from "./dto.js";
import { parseCapabilities } from "./capabilities.js";
import { toAbs, toRel } from "./paths.js";
import { cnfQuery, fetchUpstreamWith, jsonDifferences, type Upstream } from "./preview.js";
import type { SmartmetManager } from "./smartmetd.js";
import type { CheckoutState } from "./state.js";
import { conflict, sha256, stop, type Editor, type FileBatch } from "./write.js";

export interface RefactorOptions {
  /** how long a previewed plan is kept (default 10 min) */
  planTtlMs?: number;
  /** how many previewed plans are kept (default 20; the oldest goes first) */
  maxPlans?: number;
  /** server check: how often GetCapabilities is polled after applying (default 5 s) */
  pollMs?: number;
  /**
   * server check: when the capabilities have not changed, compare after this long (default 45 s: the
   * server's 30 s capabilities cache plus its rescan of the configuration)
   */
  settleMs?: number;
  /** server check: give up after this long (default 90 s) */
  maxWaitMs?: number;
  /** server check: the most layers whose stage-4 cnf is compared (default 40) */
  maxCnfLayers?: number;
  /** upstream timeout per request (default 30 s) */
  timeoutMs?: number;
}

const MAX_ARRAY = 500;
const MAX_ANSWER = 20 * 1024 * 1024;
const CNF_CONCURRENCY = 4;

/** A refused request, answered as is. */
class Answer extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super("answer");
  }
}
const badRequest = (error: string): never => {
  throw new Answer(400, { error });
};

// ---------------------------------------------------------------------------------------------
// Request validation

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k));
const isPath = (v: unknown): v is JsonPath =>
  Array.isArray(v) && v.length <= 200 && v.every((s) => typeof s === "string" || (typeof s === "number" && Number.isInteger(s) && s >= 0));

function relPath(co: Checkout, v: unknown, what: string): RelPath {
  if (typeof v !== "string" || toAbs(co, v) === undefined) return badRequest(`Bad ${what}`);
  return v;
}
function relPaths(co: Checkout, v: unknown, what: string): RelPath[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_ARRAY) return badRequest(`Bad ${what}`);
  return v.map((x) => relPath(co, x, what));
}

/** The body of POST /api/refactor/preview; throws a 400 Answer for anything else. */
export function parseRefactorRequest(co: Checkout, body: unknown): RefactorRequest {
  if (!isObj(body) || !onlyKeys(body, ["kind", "args"]) || !isObj(body.args)) return badRequest("Bad request body");
  const a = body.args;
  switch (body.kind) {
    case "use-include":
      if (!onlyKeys(a, ["product", "path", "include"]) || !isPath(a.path)) return badRequest("Bad use-include arguments");
      return { kind: "use-include", args: { product: relPath(co, a.product, "product"), path: a.path, include: relPath(co, a.include, "include") } };
    case "extract-include": {
      if (!onlyKeys(a, ["occurrences", "newFile"]) || !Array.isArray(a.occurrences) || a.occurrences.length === 0 || a.occurrences.length > MAX_ARRAY)
        return badRequest("Bad extract-include arguments");
      const occurrences = a.occurrences.map((o: unknown) => {
        if (!isObj(o) || !onlyKeys(o, ["file", "path"]) || !isPath(o.path)) return badRequest("Bad occurrence");
        return { file: relPath(co, o.file, "occurrence file"), path: o.path };
      });
      const newFile = relPath(co, a.newFile, "newFile");
      if (!newFile.endsWith(".json")) return badRequest("The new include file must be a .json file");
      return { kind: "extract-include", args: { occurrences, newFile } };
    }
    case "consolidate":
      if (!onlyKeys(a, ["files", "keep"])) return badRequest("Bad consolidate arguments");
      return { kind: "consolidate", args: { files: relPaths(co, a.files, "files"), keep: relPath(co, a.keep, "keep") } };
    case "merge-variants":
      if (!onlyKeys(a, ["products"])) return badRequest("Bad merge-variants arguments");
      return { kind: "merge-variants", args: { products: relPaths(co, a.products, "products") } };
    default:
      return badRequest("Unknown refactoring kind");
  }
}

/** Plans the refactoring (absolute paths for core). */
export function planRefactor(co: Checkout, req: RefactorRequest, probes: ProbeIndex | undefined): PlanResult {
  const abs = (rel: RelPath) => toAbs(co, rel)!;
  switch (req.kind) {
    case "use-include":
      return planUseInclude(co, { file: abs(req.args.product), path: req.args.path }, abs(req.args.include));
    case "extract-include":
      return planExtractInclude(co, req.args.occurrences.map((o) => ({ file: abs(o.file), path: o.path })), abs(req.args.newFile));
    case "consolidate":
      return planConsolidate(co, { files: req.args.files.map(abs), keep: abs(req.args.keep) }, probes !== undefined ? { probes } : {});
    case "merge-variants":
      return planMergeIntoVariants(co, { products: req.args.products.map(abs) });
  }
}

/** What a plan writes; equal signatures mean the same changes. */
const signature = (p: RefactorPlan) => JSON.stringify({ edits: p.edits, creates: p.creates, deletes: p.deletes });

// ---------------------------------------------------------------------------------------------
// The routes

interface Stored {
  id: string;
  req: RefactorRequest;
  plan: RefactorPlan;
  signature: string;
  baseHashes: Record<RelPath, string>;
  expires: number;
}

export function registerRefactorApi(
  app: FastifyInstance,
  co: Checkout,
  state: CheckoutState,
  editor: Editor,
  smartmet: SmartmetManager,
  opts: RefactorOptions = {},
): void {
  const planTtl = opts.planTtlMs ?? 10 * 60_000;
  const maxPlans = opts.maxPlans ?? 20;
  const closing = new AbortController();
  let closed = false;
  app.addHook("onClose", async () => {
    closed = true;
    closing.abort();
  });

  const rel = (abs: string): RelPath | undefined => {
    try {
      return toRel(co, abs);
    } catch {
      return undefined;
    }
  };
  /** Core's messages quote absolute paths: shown relative. */
  const message = (m: string) => m.split(`${co.path}/`).join("").split(co.path).join(".");
  const send = (reply: FastifyReply, err: unknown) => {
    if (err instanceof Answer) return reply.code(err.status).send(err.body);
    throw err;
  };

  /** The state of the analysis for a report: indexing, updating, failed. */
  const flags = () => {
    const a = state.analysisStatus();
    const indexing = a.running || state.status().state === "building";
    return {
      indexing,
      ...(indexing && state.latestAnalysis() !== undefined ? { updating: true as const } : {}),
      ...(a.failed && !indexing ? { failed: true as const } : {}),
    };
  };

  /** The probe index, only when it is of the current state of the checkout. */
  const probes = (): ProbeIndex | undefined => state.currentAnalysis()?.probes;

  const proofDto = (r: ProofResult): ProofDto => ({
    ok: r.ok,
    checked: r.checked,
    differences: r.differences.map((d) => ({
      product: rel(d.product) ?? "",
      ...(d.variant !== undefined ? { variant: d.variant } : {}),
      what: d.what,
      detail: message(d.detail),
    })),
  });

  app.get("/api/suggestions", async (request, reply): Promise<SuggestionsDto | FastifyReply> => {
    const { product } = request.query as { product?: unknown };
    const abs = typeof product === "string" ? toAbs(co, product) : undefined;
    if (typeof product !== "string" || abs === undefined) return reply.code(400).send({ error: "Bad product parameter" });
    if (productRefOf(co, abs) === undefined || !co.fs.isFile(abs)) return reply.code(404).send({ error: "Not found" });
    const report = state.latestAnalysis()?.report;
    const suggestions: SuggestionDto[] = [];
    for (const s of report === undefined ? [] : suggestionsFor(report, abs)) {
      if (s.kind === "use-include") {
        const include = rel(s.target.include);
        if (include === undefined) continue;
        suggestions.push({
          kind: s.kind,
          message: message(s.message),
          savingLines: s.savingLines,
          target: { path: s.target.path, include, name: s.target.name },
          refactor: { kind: "use-include", args: { product, path: s.target.path, include } },
        });
      } else {
        const target = rel(s.target.product);
        const group = s.target.group.map(rel);
        if (target === undefined || group.some((g) => g === undefined)) continue;
        suggestions.push({
          kind: s.kind,
          message: message(s.message),
          savingLines: s.savingLines,
          target: { product: target, group: group as RelPath[], differing: s.target.differing },
          refactor: { kind: "merge-variants", args: { products: group as RelPath[] } },
        });
      }
    }
    return { suggestions, ...flags() };
  });

  app.get("/api/duplicates", async (): Promise<DuplicatesDto> => {
    const report = state.latestAnalysis()?.report;
    const out: DuplicatesDto = { ...flags(), files: [], blocks: [], variants: [], ranked: [] };
    if (report === undefined) return out;
    const rels = (fs: string[]) => {
      const r = fs.map(rel);
      return r.some((x) => x === undefined) ? undefined : (r as RelPath[]);
    };
    // Items with a path outside the checkout (none expected) are dropped; `ranked` is remapped.
    const index = { files: new Map<number, number>(), block: new Map<number, number>(), variants: new Map<number, number>() };
    report.files.forEach((g, i) => {
      const files = rels(g.files);
      const keep = rel(g.keep);
      if (files === undefined || keep === undefined) return;
      index.files.set(i, out.files.length);
      out.files.push({ files, bytes: g.bytes, keep, reason: message(g.reason), savingLines: g.savingLines, savingBytes: g.savingBytes, refactor: { kind: "consolidate", args: { files, keep } } });
    });
    report.blocks.forEach((b, i) => {
      const files = rels(b.occurrences.map((o) => o.file));
      const existing = b.existingInclude === undefined ? undefined : rel(b.existingInclude);
      if (files === undefined) return;
      index.block.set(i, out.blocks.length);
      out.blocks.push({
        hash: b.hash,
        text: b.text,
        lines: b.lines,
        occurrences: b.occurrences.map((o, k) => ({ file: files[k], path: o.path })),
        ...(existing !== undefined ? { existingInclude: existing } : {}),
        savingLines: b.savingLines,
        savingBytes: b.savingBytes,
      });
    });
    report.variants.forEach((g, i) => {
      const products = rels(g.products);
      if (products === undefined) return;
      index.variants.set(i, out.variants.length);
      out.variants.push({
        products,
        differing: g.differing.map((d) => ({ path: d.path, values: Object.fromEntries(Object.entries(d.values).flatMap(([f, v]) => (rel(f) === undefined ? [] : [[rel(f)!, v]]))) as Record<RelPath, JsonValue> })),
        addsQids: g.addsQids,
        blockers: g.blockers.map(message),
        savingLines: g.savingLines,
        savingBytes: g.savingBytes,
        ...(g.blockers.length === 0 ? { refactor: { kind: "merge-variants" as const, args: { products } } } : {}),
      });
    });
    for (const r of rankSavings(report)) {
      const k = index[r.kind].get(r.index);
      if (k !== undefined) out.ranked.push({ ...r, index: k });
    }
    return out;
  });

  // ---- preview and apply ----

  const plans = new Map<string, Stored>();
  const prune = (now: number) => {
    for (const [id, s] of plans) if (s.expires <= now) plans.delete(id);
    while (plans.size >= maxPlans) plans.delete(plans.keys().next().value!);
  };

  /** The current bytes of a file (undefined: missing). */
  const bytesAt = (abs: string): Uint8Array | undefined => (co.fs.isFile(abs) ? co.fs.readBytes?.(abs) : undefined);

  /** The files the plan writes, checkout-relative, with their texts (null: deleted); an Answer when it cannot be applied. */
  const filesOf = (plan: RefactorPlan): { rel: RelPath; abs: string; text: string | null }[] => {
    const applied = planFiles(co.fs, plan);
    if (!applied.ok) throw new Answer(422, { error: "refused", reason: message(applied.reason) });
    return [...applied.files].map(([abs, text]) => {
      const r = rel(abs);
      if (r === undefined || toAbs(co, r) === undefined) throw new Answer(422, { error: "refused", reason: "The refactoring would write outside the editable roots" });
      return { rel: r, abs, text };
    });
  };

  app.post("/api/refactor/preview", async (request, reply) => {
    try {
      const req = parseRefactorRequest(co, request.body);
      const pr = probes();
      const r = planRefactor(co, req, pr);
      if (!r.ok) return reply.code(422).send({ error: "refused", reason: message(r.reason) });
      const files = filesOf(r.plan);
      const baseHashes: Record<RelPath, string> = {};
      const diff: RefactorPreviewDto["diff"] = [];
      for (const f of files) {
        const bytes = bytesAt(f.abs);
        baseHashes[f.rel] = bytes === undefined ? "" : sha256(bytes);
        const old = bytes === undefined ? undefined : (decodeUtf8(bytes) ?? "");
        diff.push({ file: f.rel, ...(old !== undefined ? { old } : {}), ...(f.text !== null ? { new: f.text } : {}) });
      }
      const proof = proofDto(proveEquivalent(co, r.plan, pr !== undefined ? { probes: pr } : {}));
      const now = Date.now();
      prune(now);
      const id = randomBytes(12).toString("base64url");
      plans.set(id, { id, req, plan: r.plan, signature: signature(r.plan), baseHashes, expires: now + planTtl });
      return { planId: id, kind: r.plan.kind, title: r.plan.title, diff, proof, baseHashes } satisfies RefactorPreviewDto;
    } catch (err) {
      return send(reply, err);
    }
  });

  app.post("/api/refactor/apply", async (request, reply) => {
    const body = request.body;
    if (!isObj(body) || !onlyKeys(body, ["planId"]) || typeof body.planId !== "string") return reply.code(400).send({ error: "Bad request body" });
    const stored = plans.get(body.planId);
    if (stored === undefined || stored.expires <= Date.now()) {
      plans.delete(body.planId);
      return reply.code(404).send({ error: "unknown-plan" });
    }

    // The server's view before (best effort: a failure skips the check, never the apply).
    let check: { base: string; before: Snapshot; targets: CheckTarget[] } | undefined;
    let skipped: string | undefined;
    const base = smartmet.baseUrl();
    if (base === undefined || smartmet.status().state !== "ready") skipped = "no SmartMet Server is running";
    else {
      const targets = checkTargets(co, stored.plan, probes(), opts.maxCnfLayers ?? 40);
      if (targets.length === 0) skipped = "the refactoring changes no layer the server publishes";
      else {
        const before = await snapshot(base, targets, fetchOpts());
        if (before.error !== undefined) skipped = `the server could not be read before applying: ${message(before.error)}`;
        else check = { base, before, targets };
      }
    }

    const outcome = await editor.writeFiles((): FileBatch => {
      for (const [r, hash] of Object.entries(stored.baseHashes)) {
        const bytes = bytesAt(toAbs(co, r)!);
        if ((bytes === undefined ? "" : sha256(bytes)) !== hash) conflict(r, bytes);
      }
      const pr = probes();
      const again = planRefactor(co, stored.req, pr);
      if (!again.ok) return stop(409, { error: "stale", reason: message(again.reason) });
      if (signature(again.plan) !== stored.signature) return stop(409, { error: "stale", reason: "The refactoring would now make different changes; preview it again" });
      const proof = proveEquivalent(co, again.plan, pr !== undefined ? { probes: pr } : {});
      if (!proof.ok) return stop(422, { error: "proof-failed", proof: proofDto(proof) });
      let files;
      try {
        files = filesOf(again.plan);
      } catch (err) {
        if (err instanceof Answer) return stop(err.status, err.body);
        throw err;
      }
      return {
        label: again.plan.title,
        files: files.map((f) => ({ file: f.rel, baseHash: stored.baseHashes[f.rel] ?? "", after: f.text === null ? undefined : new TextEncoder().encode(f.text) })),
      };
    });
    if (outcome.status !== 200) return reply.code(outcome.status).send(outcome.body);
    plans.delete(stored.id);
    let serverCheck: ServerCheckStatus;
    if (check !== undefined) {
      serverCheck = { status: "pending" };
      const c = check;
      void runCheck(stored.id, c.base, c.targets, c.before).catch((err) => {
        if (!closed) state.publish({ type: "refactor-check", planId: stored.id, ok: false, checked: 0, differences: [], error: message(String((err as Error).message ?? err)) });
      });
    } else serverCheck = { status: "skipped", reason: skipped ?? "not checked" };
    return { ...(outcome.body as EditResponse), serverCheck };
  });

  // ---- the server check ----

  const fetchOpts = () => ({ timeoutMs: opts.timeoutMs ?? 30_000, maxBytes: MAX_ANSWER, signal: closing.signal });
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      closing.signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
    });

  /** After applying: wait until the server shows the change (or surely would), then compare. */
  async function runCheck(planId: string, base: string, targetsBefore: CheckTarget[], before: Snapshot): Promise<void> {
    const pollMs = opts.pollMs ?? 5000;
    const settleMs = opts.settleMs ?? 45_000;
    const maxWaitMs = opts.maxWaitMs ?? 90_000;
    const start = Date.now();
    const names = new Set(targetsBefore.flatMap((t) => (t.layer !== undefined ? [t.layer] : [])));
    // The layers after: the affected products as they are now (a merge publishes new variants).
    const targets = afterTargets(co, targetsBefore, opts.maxCnfLayers ?? 40);
    for (const t of targets) if (t.layer !== undefined) names.add(t.layer);
    for (;;) {
      await sleep(pollMs);
      if (closed) return;
      const elapsed = Date.now() - start;
      const caps = await fetchCaps(base, fetchOpts());
      const changed = caps.layers !== undefined && capsDiffer(before.caps!, caps.layers, names);
      if (changed) await sleep(pollMs); // the change may come in more than one rescan
      if (changed || elapsed >= settleMs || elapsed >= maxWaitMs) break;
    }
    if (closed) return;
    const after = await snapshot(base, targets, fetchOpts());
    const event: RefactorCheckEvent = after.error !== undefined
      ? { type: "refactor-check", planId, ok: false, checked: 0, differences: [], error: `the server could not be read after applying: ${message(after.error)}` }
      : compareSnapshots(planId, before, after, names, targetsBefore, targets);
    if (!closed) state.publish(event);
  }
}

// ---------------------------------------------------------------------------------------------
// Server check helpers

/** A layer to compare: a WMS layer (variant) or a Dali product. */
export interface CheckTarget {
  /** WMS layer name; undefined for Dali */
  layer?: string;
  /** a key naming it in the comparison: the WMS layer name, or `dali:<customer>/<product>` */
  key: string;
  product: ProductRef;
  root?: RNode;
  /** compare its stage-4 cnf */
  cnf: boolean;
}

interface Snapshot {
  /** GetCapabilities: layer name → title and abstract */
  caps?: Map<string, { title?: string; abstract?: string }>;
  /** by CheckTarget.key: the stage-4 cnf, or the server's error */
  cnf: Map<string, { value?: JsonValue; error?: string }>;
  error?: string;
}

function layersOf(co: Checkout, p: ProductRef): CheckTarget[] {
  if (!co.fs.isFile(p.file)) return [];
  if (p.root === "dali") return [{ key: `dali:${p.customer}/${p.name}`, product: p, cnf: true }];
  if (p.root !== "wms") return [];
  return expandWmsLayers(co, p).layers.flatMap((l) =>
    l.name === undefined || l.name === "" ? [] : [{ layer: l.name, key: l.name, product: p, ...(l.root !== undefined ? { root: l.root } : {}), cnf: true }],
  );
}

/**
 * The layers a plan affects (core's affectedProducts: with the probe index exactly the products that
 * read a changed file; without it every product of the touched roots), the planner's own and the
 * changed products first; the cnf of at most `maxCnf` of them is compared.
 */
export function checkTargets(co: Checkout, plan: RefactorPlan, probes: ProbeIndex | undefined, maxCnf: number): CheckTarget[] {
  const first = new Set([...plan.affected, ...plan.edits.map((e) => e.file), ...plan.deletes]);
  const all = affectedProducts(co, plan, probes);
  const ordered = [...all.filter((f) => first.has(f)), ...all.filter((f) => !first.has(f))];
  const out: CheckTarget[] = [];
  for (const f of ordered) {
    const p = productRefOf(co, f);
    if (p === undefined) continue;
    for (const t of layersOf(co, p)) out.push({ ...t, cnf: out.filter((x) => x.cnf).length < maxCnf });
  }
  return out;
}

/** The same products after applying (plus the files the plan created are not products: none). */
function afterTargets(co: Checkout, before: CheckTarget[], maxCnf: number): CheckTarget[] {
  const products = new Map<string, ProductRef>();
  for (const t of before) products.set(t.product.file, t.product);
  const cnfKeys = new Set(before.filter((t) => t.cnf).map((t) => t.key));
  const cnfProducts = new Set(before.filter((t) => t.cnf).map((t) => t.product.file));
  const out: CheckTarget[] = [];
  for (const p of products.values()) {
    for (const t of layersOf(co, p)) {
      // a layer compared before is compared after; a new one when its product was compared
      const cnf = cnfKeys.has(t.key) || (cnfProducts.has(p.file) && out.filter((x) => x.cnf).length < maxCnf);
      out.push({ ...t, cnf });
    }
  }
  return out;
}

async function fetchCaps(base: string, o: { timeoutMs: number; maxBytes: number; signal?: AbortSignal }): Promise<{ layers?: Snapshot["caps"]; error?: string }> {
  const u = await fetchUpstreamWith(base, "/wms", new URLSearchParams({ service: "WMS", request: "GetCapabilities", version: "1.3.0" }), o);
  if (!("bytes" in u) || u.status !== 200) return { error: `GetCapabilities: ${upstreamError(u)}` };
  try {
    const layers = new Map<string, { title?: string; abstract?: string }>();
    for (const [name, l] of parseCapabilities(u.bytes.toString("utf8"))) {
      layers.set(name, { ...(l.title !== undefined ? { title: l.title } : {}), ...(l.abstract !== undefined ? { abstract: l.abstract } : {}) });
    }
    return { layers };
  } catch {
    return { error: "GetCapabilities: the answer is not XML" };
  }
}

const upstreamError = (u: Upstream) => ("error" in u ? u.error : `HTTP ${u.status}`);

async function fetchCnf(base: string, t: CheckTarget, o: { timeoutMs: number; maxBytes: number; signal?: AbortSignal }): Promise<{ value?: JsonValue; error?: string }> {
  const q = cnfQuery(t.product, t.layer !== undefined ? { name: t.layer, ...(t.root !== undefined ? { root: t.root } : {}) } : undefined, 4);
  const u = await fetchUpstreamWith(base, q.path, q.params, o);
  if (!("bytes" in u) || u.status !== 200) return { error: upstreamError(u) };
  const doc = parseJsonDoc(u.bytes.toString("utf8"));
  if (doc.value === undefined || doc.issues.some((i) => i.code === "json-syntax")) return { error: "the answer is not JSON" };
  return { value: doc.value };
}

async function snapshot(base: string, targets: CheckTarget[], o: { timeoutMs: number; maxBytes: number; signal?: AbortSignal }): Promise<Snapshot> {
  const wms = targets.some((t) => t.layer !== undefined);
  const caps: { layers?: Snapshot["caps"]; error?: string } = wms ? await fetchCaps(base, o) : { layers: new Map() };
  if (caps.error !== undefined) return { cnf: new Map(), error: caps.error };
  const cnf = new Map<string, { value?: JsonValue; error?: string }>();
  const todo = targets.filter((t) => t.cnf);
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const t = todo[next++];
      cnf.set(t.key, await fetchCnf(base, t, o));
    }
  };
  await Promise.all(Array.from({ length: Math.min(CNF_CONCURRENCY, todo.length) }, worker));
  return { caps: caps.layers ?? new Map(), cnf };
}

function capsDiffer(a: NonNullable<Snapshot["caps"]>, b: NonNullable<Snapshot["caps"]>, names: Set<string>): boolean {
  for (const n of names) {
    const x = a.get(n);
    const y = b.get(n);
    if ((x === undefined) !== (y === undefined)) return true;
    if (x !== undefined && y !== undefined && (x.title !== y.title || x.abstract !== y.abstract)) return true;
  }
  return false;
}

const show = (v: string | undefined) => (v === undefined ? "(none)" : JSON.stringify(v));

function compareSnapshots(planId: string, before: Snapshot, after: Snapshot, names: Set<string>, targetsBefore: CheckTarget[], targetsAfter: CheckTarget[]): RefactorCheckEvent {
  const differences: RefactorCheckEvent["differences"] = [];
  const a = before.caps!;
  const b = after.caps!;
  for (const n of [...names].sort()) {
    const x = a.get(n);
    const y = b.get(n);
    if (x === undefined && y === undefined) continue;
    if (x === undefined || y === undefined) {
      differences.push({ layer: n, what: "name", detail: x === undefined ? "listed by the server after but not before" : "listed by the server before but not after" });
      continue;
    }
    if (x.title !== y.title) differences.push({ layer: n, what: "title", detail: `${show(x.title)} → ${show(y.title)}` });
    if (x.abstract !== y.abstract) differences.push({ layer: n, what: "abstract", detail: `${show(x.abstract)} → ${show(y.abstract)}` });
  }
  let checked = 0;
  const keys = new Set([...targetsBefore, ...targetsAfter].filter((t) => t.cnf).map((t) => t.key));
  for (const k of [...keys].sort()) {
    const x = before.cnf.get(k);
    const y = after.cnf.get(k);
    if (x?.value === undefined) continue; // not rendered before (e.g. no data): nothing to compare
    checked++;
    if (y === undefined) {
      differences.push({ layer: k, what: "name", detail: "published before but not after" });
      continue;
    }
    if (y.value === undefined) {
      differences.push({ layer: k, what: "stage4", detail: `the server fails after: ${y.error ?? "no answer"}` });
      continue;
    }
    const d = jsonDifferences(x.value, y.value, 1)[0];
    const j = (v: JsonValue | undefined) => (v === undefined ? "(absent)" : JSON.stringify(v));
    if (d !== undefined) differences.push({ layer: k, what: "stage4", detail: `${d.path.join(".") || "(root)"}: ${j(d.server)} → ${j(d.core)}` });
  }
  return { type: "refactor-check", planId, ok: differences.length === 0, checked, differences };
}
