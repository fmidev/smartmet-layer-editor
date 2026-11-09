// Suggestions, the duplication report and refactorings (spec §8): the routes over core's analysis
// (refactor/duplicates.ts), planners (refactor/actions.ts) and equivalence proof (refactor/proof.ts).
//
// - The report and the probe index are CheckoutState's lazy computations (lazy.ts), each tagged with
//   the change generation it was made at. The report and suggestions routes never wait: they serve the
//   latest report (stale: true after a change) and ask for a new one in the background. Preview and
//   apply prove only with the probe index of the current generation: they wait for it (25 s), else
//   answer 503; the proof never falls back to resolving whole roots synchronously.
// - A preview plans, proves and keeps the plan (10 minutes, at most 20). Applying re-checks the base
//   hashes, re-plans (the plan must be the same), re-proves and writes the proven bytes as one undoable
//   batch (Editor.writeFiles), all inside the writer's queue.
// - With a SmartMet Server available, the server's GetCapabilities names, titles and abstracts and the
//   stage-4 cnf of the affected layers are recorded before applying and compared once the server has
//   picked the change up (§8.4); the result goes out as the SSE event `refactor-check`.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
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
  AnalysisFailedDto,
  AnalysisUpdatingDto,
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
  /** server check: the most time the snapshot before applying may take, else the check is skipped (default 15 s) */
  snapshotBudgetMs?: number;
  /** how long preview and apply wait for the probe index of the current state before answering 503 (default 25 s) */
  analysisWaitMs?: number;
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
  /** the proof at preview held (else apply refuses; no server check is prepared) */
  proofOk: boolean;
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

  /**
   * The latest report (asking for the current one in the background) and its flags: indexing while
   * a newer one is being made, updating when an older one is served meanwhile, stale when the one
   * served is of an earlier state of the checkout, failed when making it failed. peek: serve what there
   * is without asking for a new one (unanalysed when none was ever made).
   */
  const latestReport = (peek = false) => {
    if (!peek) state.report.request();
    const latest = state.report.latest();
    // A peek asks for nothing: only a report already asked for is coming.
    const indexing = state.report.pending() || (!peek && latest?.stale !== false && state.status().state === "building");
    const refactorDisabled = disabledBy(latest?.value.symlinks);
    const flags = {
      indexing,
      ...(indexing && latest !== undefined ? { updating: true as const } : {}),
      ...(latest?.stale === true ? { stale: true as const } : {}),
      ...(state.report.failed() ? { failed: true as const } : {}),
      ...(latest === undefined && !indexing ? { unanalysed: true as const } : {}),
      ...(refactorDisabled !== undefined ? { refactorDisabled } : {}),
    };
    return { report: latest?.value, flags };
  };
  const analysisWaitMs = opts.analysisWaitMs ?? 25_000;
  /** No probe index of the current state: 500 when making it failed (the next request tries again), else 503. */
  const updating = (reply: FastifyReply) => {
    const failure = state.probes.failureReason();
    if (failure !== undefined)
      return reply.code(500).send({ error: "analysis-failed", reason: `Analysing the checkout failed: ${message(failure)} (see the server log)` } satisfies AnalysisFailedDto);
    return reply.code(503).send({ error: "analysis-updating", reason: "The checkout is being analysed after a change; retry in a moment" } satisfies AnalysisUpdatingDto);
  };

  /**
   * Why no refactoring may be applied, or undefined. The proof keys files by path and cannot tell
   * that two paths are one file, so a checkout with symbolic links below the roots is refused.
   */
  const disabledBy = (symlinks: readonly string[] | undefined): string | undefined => {
    if (symlinks === undefined || symlinks.length === 0) return undefined;
    const shown = symlinks.slice(0, 3).map((f) => rel(f) ?? f);
    const more = symlinks.length > shown.length ? ` and ${symlinks.length - shown.length} more` : "";
    return `Refactoring is disabled: the checkout contains symlinks (${shown.join(", ")}${more}), which the equivalence proof does not model.`;
  };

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
    const { product, peek } = request.query as { product?: unknown; peek?: unknown };
    const abs = typeof product === "string" ? toAbs(co, product) : undefined;
    if (typeof product !== "string" || abs === undefined) return reply.code(400).send({ error: "Bad product parameter" });
    if (productRefOf(co, abs) === undefined || !co.fs.isFile(abs)) return reply.code(404).send({ error: "Not found" });
    // Cheap: the latest report's suggestions (stale: true after a change), never waiting for a new one.
    // peek=1: never starts an analysis (opening a product is not a reason to analyse the checkout).
    const { report, flags } = latestReport(peek === "1");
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
    return { suggestions, ...flags };
  });

  const DUP_LIST_CAP = 50;
  app.get("/api/duplicates", async (req): Promise<DuplicatesDto> => {
    const { report, flags } = latestReport();
    const q = req.query as { limit?: string; ranked?: string };
    const n = Number(q.limit);
    const limit = q.limit !== undefined && Number.isInteger(n) && n >= 0 ? Math.min(n, 2000) : 100;
    const out: DuplicatesDto = { ...flags, files: [], blocks: [], variants: [], totals: { files: 0, blocks: 0, variants: 0 }, limit };
    if (q.ranked === "1") out.ranked = [];
    if (report === undefined) return out;
    const rels = (fs: string[]) => {
      const r = fs.map(rel);
      return r.some((x) => x === undefined) ? undefined : (r as RelPath[]);
    };
    const cap = <T>(xs: T[]): { list: T[]; more?: number } => (xs.length > DUP_LIST_CAP ? { list: xs.slice(0, DUP_LIST_CAP), more: xs.length - DUP_LIST_CAP } : { list: xs });
    type Item<T> = { orig: number; dto: T };
    const bySaving = <T extends { savingLines: number; savingBytes: number }>(xs: Item<T>[]) =>
      xs.sort((a, b) => b.dto.savingLines - a.dto.savingLines || b.dto.savingBytes - a.dto.savingBytes || a.orig - b.orig);
    // Items with a path outside the checkout (none expected) are dropped. Each list is sorted by saving
    // and trimmed to `limit`; display lists inside an entry are capped (`more`), `refactor` stays complete.
    const files: Item<DuplicatesDto["files"][number]>[] = [];
    const blocks: Item<DuplicatesDto["blocks"][number]>[] = [];
    const variants: Item<DuplicatesDto["variants"][number]>[] = [];
    report.files.forEach((g, i) => {
      const fs = rels(g.files);
      const keep = rel(g.keep);
      if (fs === undefined || keep === undefined) return;
      // the kept file always shows
      const c = cap([keep, ...fs.filter((f) => f !== keep)]);
      if (c.list.length === fs.length) c.list = fs;
      files.push({ orig: i, dto: { files: c.list, ...(c.more ? { more: c.more } : {}), bytes: g.bytes, keep, reason: message(g.reason), savingLines: g.savingLines, savingBytes: g.savingBytes, refactor: { kind: "consolidate", args: { files: fs, keep } } } });
    });
    report.blocks.forEach((b, i) => {
      const fs = rels(b.occurrences.map((o) => o.file));
      const existing = b.existingInclude === undefined ? undefined : rel(b.existingInclude);
      if (fs === undefined) return;
      const all = b.occurrences.map((o, k) => ({ file: fs[k], path: o.path }));
      const c = cap(all);
      blocks.push({
        orig: i,
        dto: {
          hash: b.hash,
          text: b.text,
          lines: b.lines,
          occurrences: c.list,
          ...(c.more ? { more: c.more, allOccurrences: all } : {}),
          ...(existing !== undefined ? { existingInclude: existing } : {}),
          savingLines: b.savingLines,
          savingBytes: b.savingBytes,
        },
      });
    });
    report.variants.forEach((g, i) => {
      const products = rels(g.products);
      if (products === undefined) return;
      const cp = cap(products);
      const differing = g.differing.map((d) => ({ path: d.path, values: Object.fromEntries(Object.entries(d.values).flatMap(([f, v]) => (rel(f) === undefined ? [] : [[rel(f)!, v]]))) as Record<RelPath, JsonValue> }));
      const cd = cap(differing);
      variants.push({
        orig: i,
        dto: {
          products: cp.list,
          ...(cp.more ? { more: cp.more } : {}),
          differing: cd.list,
          ...(cd.more ? { moreDiffering: cd.more } : {}),
          addsQids: g.addsQids,
          blockers: g.blockers.map(message),
          savingLines: g.savingLines,
          savingBytes: g.savingBytes,
          ...(g.blockers.length === 0 ? { refactor: { kind: "merge-variants" as const, args: { products } } } : {}),
        },
      });
    });
    out.totals = { files: files.length, blocks: blocks.length, variants: variants.length };
    const kept = { files: new Map<number, number>(), block: new Map<number, number>(), variants: new Map<number, number>() };
    const take = <T extends { savingLines: number; savingBytes: number }>(xs: Item<T>[], m: Map<number, number>): T[] =>
      bySaving(xs).slice(0, limit).map((x, k) => { m.set(x.orig, k); return x.dto; });
    out.files = take(files, kept.files);
    out.blocks = take(blocks, kept.block);
    out.variants = take(variants, kept.variants);
    if (out.ranked !== undefined) {
      for (const r of rankSavings(report)) {
        const k = kept[r.kind].get(r.index);
        if (k !== undefined) out.ranked.push({ ...r, index: k });
      }
    }
    return out;
  });

  // ---- preview and apply ----

  const plans = new Map<string, Stored>();
  const prune = (now: number) => {
    for (const [id, s] of plans) if (s.expires <= now) plans.delete(id);
    while (plans.size >= maxPlans) plans.delete(plans.keys().next().value!);
  };

  /** Why a file cannot be created (as writeTarget checks it), or undefined: its directory must be a real directory, no symlink on the way. */
  const createRefusal = (abs: string): string | undefined => {
    const dir = path.dirname(abs);
    try {
      if (fs.realpathSync.native(dir) !== dir) return "its directory goes through a symbolic link";
      if (!fs.statSync(dir).isDirectory()) return "its directory does not exist";
    } catch {
      return "its directory does not exist";
    }
    return undefined;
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
      // The proof needs the probe index of the current state: wait for it (never prove without).
      // Without a watcher only one made after this request started counts.
      state.refreshUnwatched();
      const pr = await state.probes.fresh(analysisWaitMs);
      if (pr === undefined || state.probes.current() !== pr) return updating(reply);
      const disabled = disabledBy(pr.symlinks);
      if (disabled !== undefined) return reply.code(422).send({ error: "refused", reason: disabled });
      const r = planRefactor(co, req, pr);
      if (!r.ok) return reply.code(422).send({ error: "refused", reason: message(r.reason) });
      const files = filesOf(r.plan);
      for (const c of r.plan.creates) {
        const why = createRefusal(c.file);
        if (why !== undefined) return reply.code(422).send({ error: "refused", reason: `${rel(c.file) ?? "?"}: ${why}` });
      }
      const baseHashes: Record<RelPath, string> = {};
      const diff: RefactorPreviewDto["diff"] = [];
      for (const f of files) {
        const bytes = bytesAt(f.abs);
        baseHashes[f.rel] = bytes === undefined ? "" : sha256(bytes);
        const old = bytes === undefined ? undefined : (decodeUtf8(bytes) ?? "");
        diff.push({ file: f.rel, ...(old !== undefined ? { old } : {}), ...(f.text !== null ? { new: f.text } : {}) });
      }
      const proof = proofDto(proveEquivalent(co, r.plan, { probes: pr }));
      const now = Date.now();
      prune(now);
      const id = randomBytes(12).toString("base64url");
      plans.set(id, { id, req, plan: r.plan, signature: signature(r.plan), baseHashes, proofOk: proof.ok, expires: now + planTtl });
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
    // The re-proof needs the probe index of the current state (checked again inside the queue).
    // Without a watcher only one made after this request started counts.
    state.refreshUnwatched();
    const ready = await state.probes.fresh(analysisWaitMs);
    if (ready === undefined) return updating(reply);
    const disabled = disabledBy(ready.symlinks);
    if (disabled !== undefined) return reply.code(422).send({ error: "refused", reason: disabled });

    /** The first file not as at the preview. */
    const changedFile = (): RelPath | undefined =>
      Object.entries(stored.baseHashes).find(([r, hash]) => {
        const bytes = bytesAt(toAbs(co, r)!);
        return (bytes === undefined ? "" : sha256(bytes)) !== hash;
      })?.[0];

    // The server's view before (best effort: a failure skips the check, never the apply). Not when
    // the apply is going to be refused anyway.
    let check: { base: string; before: Snapshot; targets: CheckTarget[] } | undefined;
    let skipped: string | undefined;
    const base = smartmet.baseUrl();
    if (base === undefined || smartmet.status().state !== "ready") skipped = "no SmartMet Server is running";
    else if (!stored.proofOk || changedFile() !== undefined) skipped = "the refactoring cannot be applied as previewed";
    else {
      const targets = checkTargets(co, stored.plan, state.probes.current(), maxCnf);
      if (targets.length === 0) skipped = "the refactoring changes no layer the server publishes";
      else {
        const before = await snapshot(base, targets, { ...fetchOpts(), budgetMs: snapshotBudgetMs });
        if (before.error !== undefined) skipped = `the server could not be read before applying: ${message(before.error)}`;
        else check = { base, before, targets };
      }
    }

    const outcome = await editor.writeFiles((): FileBatch => {
      const changed = changedFile();
      if (changed !== undefined) conflict(changed, bytesAt(toAbs(co, changed)!));
      const pr = state.probes.current();
      // The checkout changed while waiting (e.g. the server snapshot): the index is being made again.
      if (pr === undefined) return stop(503, { error: "analysis-updating", reason: "The checkout changed; retry in a moment" });
      const off = disabledBy(pr.symlinks);
      if (off !== undefined) return stop(422, { error: "refused", reason: off });
      const again = planRefactor(co, stored.req, pr);
      if (!again.ok) return stop(409, { error: "stale", reason: message(again.reason) });
      if (signature(again.plan) !== stored.signature) return stop(409, { error: "stale", reason: "The refactoring would now make different changes; preview it again" });
      const proof = proveEquivalent(co, again.plan, { probes: pr });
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
    // our own write has moved the generation already; a later move is someone else's change
    const generation = state.generation();
    let serverCheck: ServerCheckStatus;
    if (check !== undefined) {
      serverCheck = { status: "pending" };
      const c = check;
      void runCheck(stored.id, stored.plan, c.base, c.targets, c.before, generation).catch((err) => {
        if (!closed)
          state.publish({ type: "refactor-check", planId: stored.id, ok: false, checked: 0, total: 0, truncated: false, waited: "timeout", differences: [], error: message(String((err as Error).message ?? err)) });
      });
    } else serverCheck = { status: "skipped", reason: skipped ?? "not checked" };
    return { ...(outcome.body as EditResponse), serverCheck };
  });

  // ---- the server check ----

  const maxCnf = opts.maxCnfLayers ?? 40;
  const snapshotBudgetMs = opts.snapshotBudgetMs ?? 15_000;
  const fetchOpts = () => ({ timeoutMs: opts.timeoutMs ?? 30_000, maxBytes: MAX_ANSWER, signal: closing.signal });
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      closing.signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
    });

  /** After applying: wait until the server shows the change (or surely would), then compare. */
  async function runCheck(planId: string, plan: RefactorPlan, base: string, targetsBefore: CheckTarget[], before: Snapshot, generation: number): Promise<void> {
    const pollMs = opts.pollMs ?? 5000;
    const settleMs = opts.settleMs ?? 45_000;
    const maxWaitMs = opts.maxWaitMs ?? 90_000;
    const start = Date.now();
    // The layers after: the affected products as they are now, and the product files the plan
    // created (a merge publishes the old layers as variants of a new file).
    const targets = afterTargets(co, plan, targetsBefore, maxCnf);
    const names = new Set([...targetsBefore, ...targets].flatMap((t) => (t.layer !== undefined ? [t.layer] : [])));
    let waited: RefactorCheckEvent["waited"] = "settled";
    for (;;) {
      await sleep(Math.min(pollMs, settleMs));
      if (closed) return;
      const elapsed = Date.now() - start;
      // Dali products are not in any capabilities: only the wait.
      const caps = names.size === 0 ? {} : await fetchCaps(base, fetchOpts());
      const changed = caps.layers !== undefined && capsDiffer(before.caps!, caps.layers, names);
      if (changed) {
        await sleep(pollMs); // the change may come in more than one rescan
        waited = "changed";
        break;
      }
      if (elapsed >= settleMs) break;
      if (Date.now() - start >= maxWaitMs) {
        waited = "timeout";
        break;
      }
    }
    if (closed) return;
    const after = await snapshot(base, targets, fetchOpts());
    const all = new Set([...targetsBefore, ...targets].map((t) => t.key));
    const truncated = [...targetsBefore, ...targets].some((t) => !t.cnf);
    const event: RefactorCheckEvent =
      after.error !== undefined
        ? { type: "refactor-check", planId, ok: false, checked: 0, total: all.size, truncated, waited, differences: [], error: `the server could not be read after applying: ${message(after.error)}` }
        : { ...compareSnapshots(planId, before, after, names, targetsBefore, targets), total: all.size, truncated, waited };
    if (state.generation() !== generation) event.note = "The checkout changed during the check: a difference may come from another change.";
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
  let cnf = 0;
  for (const f of ordered) {
    const p = productRefOf(co, f);
    if (p === undefined) continue;
    for (const t of layersOf(co, p)) {
      const compare = cnf < maxCnf;
      if (compare) cnf++;
      out.push({ ...t, cnf: compare });
    }
  }
  return out;
}

/**
 * The layers after applying: those of the products checked before as they are now, and of every
 * product file the plan created or edited. A layer whose cnf was compared before is compared after
 * (a merge moves layers into variants of a new file under the same names); another one only while
 * fewer than `maxCnf` are compared.
 */
function afterTargets(co: Checkout, plan: RefactorPlan, before: CheckTarget[], maxCnf: number): CheckTarget[] {
  const products = new Map<string, ProductRef>();
  for (const t of before) products.set(t.product.file, t.product);
  for (const f of [...plan.creates.map((c) => c.file), ...plan.edits.map((e) => e.file)]) {
    const p = productRefOf(co, path.posix.normalize(f));
    if (p !== undefined && !products.has(p.file)) products.set(p.file, p);
  }
  const compared = new Set(before.filter((t) => t.cnf).map((t) => t.key));
  const all = [...products.values()].flatMap((p) => layersOf(co, p));
  let cnf = all.filter((t) => compared.has(t.key)).length;
  return all.map((t) => {
    if (compared.has(t.key)) return { ...t, cnf: true };
    const compare = cnf < maxCnf;
    if (compare) cnf++;
    return { ...t, cnf: compare };
  });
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

/** The server's view of the targets; with `budgetMs`, all of it within that time or an error. */
async function snapshot(base: string, targets: CheckTarget[], opts: { timeoutMs: number; maxBytes: number; signal?: AbortSignal; budgetMs?: number }): Promise<Snapshot> {
  const budget = opts.budgetMs === undefined ? undefined : AbortSignal.timeout(opts.budgetMs);
  const signals = [opts.signal, budget].filter((x): x is AbortSignal => x !== undefined);
  const o = { timeoutMs: opts.timeoutMs, maxBytes: opts.maxBytes, ...(signals.length > 0 ? { signal: AbortSignal.any(signals) } : {}) };
  const over = () => (budget?.aborted === true ? { cnf: new Map(), error: `no complete answer within ${Math.round(opts.budgetMs! / 1000)} s` } : undefined);
  const wms = targets.some((t) => t.layer !== undefined);
  const caps: { layers?: Snapshot["caps"]; error?: string } = wms ? await fetchCaps(base, o) : { layers: new Map() };
  if (caps.error !== undefined) return over() ?? { cnf: new Map(), error: caps.error };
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
  const late = over();
  if (late !== undefined) return late;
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

function compareSnapshots(
  planId: string,
  before: Snapshot,
  after: Snapshot,
  names: Set<string>,
  targetsBefore: CheckTarget[],
  targetsAfter: CheckTarget[],
): Pick<RefactorCheckEvent, "type" | "planId" | "ok" | "checked" | "differences"> {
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
