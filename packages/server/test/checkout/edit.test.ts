// Whole-checkout editing acceptance (opt-in via WMS_CONF; skipped without it). The checkout is copied
// (without .git and node_modules; node_modules is symlinked for the linters) into a temp directory,
// the app runs on the copy, and the edits the UI makes go through the HTTP API:
//   colour change in a CSS-coloured isoband scale, band split, added layer, qid rename, variant
//   override, private copy of a shared include; each applied, checked, undone and checked again, then
//   all stacked and undone in reverse.
// (a) every edit changes exactly the expected bytes; (b) eslint/stylelint (the checkout's own) report no new
// problems for the touched files; (c) after undoing everything the copy is byte-identical to the original;
// (d) the real checkout is byte-identical before and after (git status and every tracked/untracked file).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import {
  addLayer,
  applyCssEdits,
  applyJsonEdits,
  editsFromCompact,
  expandWmsLayers,
  listProducts,
  openCheckout,
  parseJsonDoc,
  readScale,
  setBandColour,
  setVariantValue,
  splitBand,
  type FileEdits,
  type RNode,
  variantOverrideKey,
  type JsonEdit,
  type JsonPath,
  type JsonValue,
} from "@smartmet-layer-editor/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { confinedFs } from "../../src/confine.js";
import type { BatchEditRequest, EditResponse, FileDto, OutlineDto, ProductDto, ScaleDto, ScaleOpRequest } from "../../src/dto.js";
import { newToken } from "../../src/security.js";

const SKIP_MESSAGE = "WMS_CONF not set: whole-checkout tests skipped";
const conf = process.env.WMS_CONF;

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

// ---- the real checkout: (d) ----

function git(real: string, args: string[]): string {
  const r = spawnSync("git", ["-C", real, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed (${r.status}): ${r.stderr}`);
  return r.stdout;
}

/** git status --porcelain and a hash over the path and content of every tracked and untracked (not ignored) file. */
function snapshotReal(real: string): { status: string; hash: string; files: number } {
  const status = git(real, ["status", "--porcelain", "--ignored"]);
  const names = git(real, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean).sort();
  const h = createHash("sha256");
  for (const n of names) {
    h.update(n + "\0");
    let content: string;
    try {
      content = sha(fs.readFileSync(path.join(real, n)));
    } catch {
      content = "(unreadable or removed)";
    }
    h.update(content + "\0");
  }
  return { status, hash: h.digest("hex"), files: names.length };
}

// ---- the copy ----

/** Every file below dir (not following symlinks; node_modules is skipped) by relative path with its content hash. */
function snapshotTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(path.relative(dir, p), sha(fs.readFileSync(p)));
    }
  };
  walk(dir);
  return out;
}

function changedFiles(a: Map<string, string>, b: Map<string, string>): string[] {
  const out: string[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k)) out.push(k);
  return out.sort();
}

/** The differing middle of two texts: what was removed from a and what was added in b. */
function region(a: string, b: string): { at: number; removed: string; added: string } {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return { at: p, removed: a.slice(p, a.length - s), added: b.slice(p, b.length - s) };
}

// ---- linters (b) ----

interface Lint { [file: string]: string[] }

/** The messages (rule and text, no positions) per file, as multisets in sorted arrays. */
function lint(copy: string, files: string[]): Lint {
  const out: Lint = {};
  const run = (cmd: string[], fs_: string[]) => {
    if (fs_.length === 0) return;
    const r = spawnSync("nice", ["npx", "--no-install", ...cmd, ...fs_], { cwd: copy, encoding: "utf8", maxBuffer: 1 << 28 });
    const text = (r.stdout.trim() !== "" ? r.stdout : r.stderr).trim();
    let results: { filePath?: string; source?: string; messages?: { ruleId?: string | null; message: string }[]; warnings?: { rule: string; text: string }[]; parseErrors?: unknown[] }[];
    try {
      results = JSON.parse(text);
    } catch {
      throw new Error(`${cmd.join(" ")}: no JSON output (exit ${r.status}): ${text.slice(0, 500)}`);
    }
    for (const x of results) {
      const abs = x.filePath ?? x.source ?? "";
      const rel = path.relative(copy, abs);
      const msgs = x.messages !== undefined ? x.messages.map((m) => `${m.ruleId ?? "?"}: ${m.message}`) : (x.warnings ?? []).map((w) => `${w.rule}: ${w.text}`);
      out[rel] = msgs.sort();
    }
  };
  run(["eslint", "--ext", ".json,.jsonc", "-f", "json"], files.filter((f) => /\.jsonc?$/.test(f)));
  run(["stylelint", "-f", "json"], files.filter((f) => f.endsWith(".css")));
  return out;
}

/** after must not hold a message (with multiplicity) that before did not. */
function newProblems(before: string[] | undefined, after: string[] | undefined): string[] {
  const left = [...(before ?? [])];
  const extra: string[] = [];
  for (const m of after ?? []) {
    const i = left.indexOf(m);
    if (i >= 0) left.splice(i, 1);
    else extra.push(m);
  }
  return extra;
}

// ---- the suite ----

interface Edit {
  name: string;
  /** what the target is, for the log */
  target: string;
  /** files the edit may touch (linted before) */
  mayTouch: () => string[];
  /** the edit, sent through the API; checks of the new content are made in `verify` */
  apply: () => Promise<{ res: EditResponse; check: (before: Map<string, string>, after: Map<string, string>, changed: string[]) => Promise<void>; lintMap?: Record<string, string> }>;
}

if (!conf) {
  describe.skip(SKIP_MESSAGE, () => {
    it("editing acceptance on a copy", () => {});
  });
} else {
  describe("editing acceptance on a temporary copy of the checkout", () => {
    const realConf = fs.realpathSync.native(conf);
    const token = newToken();
    let tmp = "";
    let copy = "";
    let base = "";
    let app: Awaited<ReturnType<typeof createApp>>["app"];
    let state: Awaited<ReturnType<typeof createApp>>["state"];
    let realBefore: ReturnType<typeof snapshotReal>;
    let original: Map<string, string>;
    const logged: unknown[] = [];
    const timings: [string, number][] = [];
    const edits: Edit[] = [];
    const q = encodeURIComponent;

    const time = async <T>(what: string, f: () => Promise<T>): Promise<T> => {
      const t = performance.now();
      try {
        return await f();
      } finally {
        timings.push([what, performance.now() - t]);
      }
    };
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const get = async <T>(p: string): Promise<T> => {
      const r = await fetch(`${base}${p}`, { headers: { authorization: `Bearer ${token}` } });
      if (r.status !== 200) throw new Error(`GET ${p}: ${r.status} ${await r.text()}`);
      return (await r.json()) as T;
    };
    const post = async (p: string, body: unknown): Promise<{ status: number; body: unknown }> => {
      const r = await fetch(`${base}${p}`, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    const ok = async (p: string, body: unknown): Promise<EditResponse> => {
      const r = await post(p, body);
      expect(r.status, `${p}: ${JSON.stringify(r.body)}`).toBe(200);
      return r.body as EditResponse;
    };
    const read = (rel: string) => fs.readFileSync(path.join(copy, rel), "utf8");
    const file = (rel: string) => get<FileDto>(`/api/file?file=${q(rel)}`);
    const product = (rel: string) => get<ProductDto>(`/api/product?file=${q(rel)}`);
    const scaleOf = (t: { product: string; layer: JsonPath; variant?: number }) =>
      get<ScaleDto>(`/api/scale?product=${q(t.product)}&layer=${q(JSON.stringify(t.layer))}${t.variant !== undefined ? `&variant=${t.variant}` : ""}`);
    /** The texts core's scale operation produces from the files on disk now (checkout-relative path to text). */
    const expectedScale = (t: { product: string; layer: JsonPath; variant?: number }, op: (scale: NonNullable<ReturnType<typeof readScale>>) => FileEdits): Map<string, string> => {
      const co = openCheckout(confinedFs(copy), copy);
      const p = listProducts(co, "wms").find((x) => x.file === path.join(copy, t.product));
      if (!p) throw new Error(`no product ${t.product}`);
      const w = expandWmsLayers(co, p, t.variant === undefined ? {} : { only: t.variant });
      let n: RNode | undefined = w.layers[0]?.root;
      for (const seg of t.layer) {
        if (n === undefined) break;
        n = typeof seg === "number" ? (n.kind === "array" ? n.items[seg] : undefined) : n.kind === "object" ? n.entries.get(seg) : undefined;
      }
      const scale = n === undefined ? undefined : readScale(co, p.root, p.customer, n);
      if (!scale) throw new Error("no scale to compute the expected edit from");
      const out = new Map<string, string>();
      for (const e of op(scale)) {
        const rel = path.relative(copy, e.file);
        const text = out.get(rel) ?? fs.readFileSync(path.join(copy, rel), "utf8");
        const r = e.json !== undefined ? applyJsonEdits(text, e.json) : applyCssEdits(text, e.css ?? []);
        if (!r.ok) throw new Error(`${rel}: ${r.reason}`);
        out.set(rel, r.text);
      }
      return out;
    };
    const undo = (id: string) => ok("/api/undo", { id });

    beforeAll(async () => {
      realBefore = snapshotReal(realConf);
      tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-edit-")));
      copy = path.join(tmp, "conf");
      fs.mkdirSync(copy);
      await time("copy checkout", async () => {
        for (const e of fs.readdirSync(realConf)) {
          if (e === ".git" || e === "node_modules") continue;
          const r = spawnSync("cp", ["-a", path.join(realConf, e), copy], { encoding: "utf8" });
          if (r.status !== 0) throw new Error(`cp ${e}: ${r.stderr}`);
        }
        if (fs.existsSync(path.join(realConf, "node_modules"))) fs.symlinkSync(path.join(realConf, "node_modules"), path.join(copy, "node_modules"), "dir");
      });
      original = snapshotTree(copy);
      let port = 0;
      ({ app, state } = await createApp({ conf: copy, token, port: () => port, watch: false, log: (e) => logged.push(e) }));
      await app.listen({ host: "127.0.0.1", port: 0 });
      port = (app.server.address() as AddressInfo).port;
      base = `http://127.0.0.1:${port}`;
      await time("index", async () => {
        for (let i = 0; i < 12000 && state.status().state !== "ready"; i++) await new Promise((r) => setTimeout(r, 50));
        expect(state.status().state).toBe("ready");
      });
    });

    afterAll(async () => {
      // let a running index build finish so nothing reads the copy while it is removed
      for (let i = 0; i < 12000 && state && state.status().state === "building"; i++) await new Promise((r) => setTimeout(r, 50));
      await app?.close();
      if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
      console.log("timings (s):\n" + timings.map(([w, ms]) => `  ${(ms / 1000).toFixed(1).padStart(6)} ${w}`).join("\n"));
      // (d) after everything, including the cleanup of the copy (whose node_modules is a symlink into the checkout)
      const after = snapshotReal(realConf);
      expect(after.status, "real checkout: git status --porcelain").toBe(realBefore.status);
      expect(after.files, "real checkout: file count").toBe(realBefore.files);
      expect(after.hash, "real checkout: hash of every tracked and untracked file").toBe(realBefore.hash);
      expect(logged, "server errors").toEqual([]);
      expect(fs.existsSync(tmp), "temp copy removed").toBe(false);
    });

    // ---- discovery ----

    const walkOutline = (nodes: OutlineDto[], f: (n: OutlineDto) => void) => {
      for (const n of nodes) {
        f(n);
        walkOutline(n.children, f);
      }
    };
    const refsIn = (v: JsonValue | undefined, p: JsonPath = [], out: { path: JsonPath; name: string }[] = []) => {
      if (typeof v === "string") {
        if (v.startsWith("json:")) out.push({ path: p, name: v.slice(5) });
      } else if (Array.isArray(v)) v.forEach((x, i) => refsIn(x, [...p, i], out));
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) refsIn(x, [...p, k], out);
      return out;
    };
    const isObj = (v: unknown): v is { [k: string]: JsonValue } => typeof v === "object" && v !== null && !Array.isArray(v);

    interface Found {
      scale?: { product: string; layer: JsonPath; variant?: number; colourBand: number; splitBand: number; cssFile: string; files: string[] };
      layer?: { product: string; parent: JsonPath };
      rename?: { product: string; qid: string };
      variant?: { product: string; qid: string };
      share?: { product: string; include: string; refPath: JsonPath; ref: string };
    }
    const found: Found = {};

    it("finds the targets in the copy", async () => {
      const co = openCheckout(confinedFs(copy), copy);
      const products = listProducts(co, "wms").map((p) => path.relative(copy, p.file));
      let scaleFallback: Found["scale"];
      let scanned = 0;
      const t0 = performance.now();
      for (const rel of products) {
        if (found.scale && found.layer && found.rename && found.variant && found.share) break;
        scanned++;
        let dto: ProductDto;
        try {
          dto = await product(rel);
        } catch {
          continue;
        }
        if (dto.text === undefined) continue;
        const doc = parseJsonDoc(dto.text);
        const root = doc.value;
        if (!isObj(root) || doc.issues.some((i) => i.code === "json-syntax")) continue;
        const inFileLayers: OutlineDto[] = [];
        const views: OutlineDto[] = [];
        for (const l of dto.layers.slice(0, 1)) {
          walkOutline(l.outline, (n) => {
            if (n.kind === "view" && n.inFile) views.push(n);
            if (n.kind === "layer" && n.inFile) inFileLayers.push(n);
          });
        }
        // an added layer: the first in-file view whose `layers` is an array in the file
        if (!found.layer) {
          for (const v of views) {
            const arr = valueAt(root, [...v.path, "layers"]);
            if (Array.isArray(arr)) {
              found.layer = { product: rel, parent: [...v.path, "layers"] };
              break;
            }
          }
        }
        // a qid rename: an in-file layer whose qid is written once in the file and nowhere else in the checkout's variants
        if (!found.rename && !dto.hasVariants && dto.text.length < 200_000) {
          for (const n of inFileLayers) {
            if (n.qid === undefined) continue;
            const lit = new RegExp(`"qid"\\s*:\\s*"${n.qid.replace(/[^\w]/g, "\\$&")}"`, "g");
            if ((dto.text.match(lit) ?? []).length === 1 && valueAt(root, [...n.path, "qid"]) === n.qid) {
              found.rename = { product: rel, qid: n.qid };
              break;
            }
          }
        }
        // a variant override: a product whose file has variants and an in-file layer with a qid
        if (!found.variant && dto.hasVariants && Array.isArray(root.variants) && root.variants.length > 0) {
          const n = inFileLayers.find((x) => x.qid !== undefined && !x.qid.includes(".") && valueAt(root, [...x.path, "qid"]) === x.qid);
          if (n) found.variant = { product: rel, qid: n.qid! };
        }
        // a shared include used by this product through one json: reference
        if (!found.share) {
          const refs = refsIn(root);
          const includes = new Set<string>();
          for (const l of dto.layers.slice(0, 1)) walkOutline(l.outline, (n) => { if (!n.inFile && n.source.file.endsWith(".json") && n.source.file !== rel) includes.add(n.source.file); });
          for (const inc of includes) {
            const b = inc.slice(inc.lastIndexOf("/") + 1);
            const hits = refs.filter((r) => r.name === b || r.name.endsWith("/" + b));
            if (hits.length !== 1 || !inc.includes("/layers/")) continue;
            const f = await file(inc);
            if ((f.usedBy?.length ?? 0) > 1 && f.hash !== undefined) {
              found.share = { product: rel, include: inc, refPath: hits[0].path, ref: hits[0].name };
              break;
            }
          }
        }
        // a CSS-coloured isoband scale (preferring one whose files only this product uses)
        if (!found.scale) {
          const nodes: { n: OutlineDto; variant: number }[] = [];
          for (const l of dto.layers.slice(0, 1)) walkOutline(l.outline, (n) => { if (n.layerType === "isoband") nodes.push({ n, variant: l.index }); });
          for (const { n, variant } of nodes) {
            const target = { product: rel, layer: n.path, ...(dto.hasVariants ? { variant } : {}) };
            let s: ScaleDto;
            try {
              s = await scaleOf(target);
            } catch {
              continue;
            }
            if (s.kind !== "isoband" || s.readOnly !== undefined || s.cssFile === undefined) continue;
            const colourBand = s.bands.findIndex((b) => b.colourSource === "css" && b.fill?.hex !== undefined && !b.point);
            const splitBand = s.bands.findIndex((b) => !b.point && b.lo !== undefined && b.hi !== undefined && b.hi - b.lo >= 2 && Number.isInteger(b.lo) && Number.isInteger(b.hi));
            if (colourBand < 0 || splitBand < 0) continue;
            const files = Object.keys(s.hashes);
            const cand = { ...target, colourBand, splitBand, cssFile: s.cssFile, files };
            const exclusive = files.every((f) => (s.usedBy?.[f]?.length ?? 0) <= 1);
            if (exclusive) {
              found.scale = cand;
              break;
            }
            scaleFallback ??= cand;
          }
        }
      }
      found.scale ??= scaleFallback;
      console.log(`targets (scanned ${scanned} of ${products.length} wms products in ${((performance.now() - t0) / 1000).toFixed(1)} s):\n` + JSON.stringify(found, null, 1));
      expect(found.scale, "a CSS-coloured isoband scale").toBeDefined();
      expect(found.layer, "a product to add a layer to").toBeDefined();
      expect(found.rename, "a layer qid to rename").toBeDefined();
      expect(found.variant, "a product with variants").toBeDefined();
      expect(found.share, "a shared include with one reference").toBeDefined();
    });

    function valueAt(v: JsonValue | undefined, p: JsonPath): JsonValue | undefined {
      let cur: unknown = v;
      for (const s of p) {
        if (typeof s === "number") cur = Array.isArray(cur) ? cur[s] : undefined;
        else cur = isObj(cur) ? cur[s] : undefined;
        if (cur === undefined) return undefined;
      }
      return cur as JsonValue;
    }

    // ---- the edits ----

    const NEW_LAYER_QID = "slayer_acceptance_layer";
    const COPY_SUFFIX = "-slayer-acceptance";

    function define(): void {
      const sc = found.scale!;
      const scaleTarget = { product: sc.product, layer: sc.layer, ...(sc.variant !== undefined ? { variant: sc.variant } : {}) };

      edits.push({
        name: "colour change in a CSS-coloured isoband scale",
        target: `${sc.product} ${JSON.stringify(sc.layer)} band ${sc.colourBand} (css ${sc.cssFile})`,
        mayTouch: () => sc.files,
        apply: async () => {
          const s = await scaleOf(scaleTarget);
          const b = s.bands[sc.colourBand];
          const alpha = b.fill?.alpha ?? 1;
          const hex = b.fill!.hex === "#123456" ? "#654321" : "#123456";
          const colour = alpha < 1 ? `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${alpha})` : hex;
          const expected = expectedScale(scaleTarget, (sc_) => setBandColour(sc_, sc.colourBand, colour, "fill"));
          const req: ScaleOpRequest = { target: scaleTarget, op: "colour", args: { index: sc.colourBand, colour, which: "fill" }, baseHashes: s.hashes, label: "Set colour" };
          const res = await ok("/api/scale/op", req);
          return {
            res,
            check: async (before, after, changed) => {
              expect(changed.length, `files changed: ${changed.join(", ")}`).toBeGreaterThan(0);
              expect(changed, "exactly the files core's edit changes").toEqual([...expected.keys()].filter((f) => expected.get(f) !== readOriginal(f)).sort());
              for (const [f, text] of expected) expect(read(f), `exact bytes of ${f}`).toBe(text);
              const text = changed.map((f) => region(readOriginal(f), read(f)));
              const added = text.map((r) => r.added).join("|").toLowerCase();
              expect(added, "the new colour is what was added").toContain(colour.toLowerCase().replace(/^#/, ""));
              for (const r of text) expect(r.added.length + r.removed.length, "a small change").toBeLessThan(200);
              const n = await scaleOf(scaleTarget);
              expect(n.bands[sc.colourBand].fill?.hex, "scale reads the new colour").toBe(hex);
              expect(n.bands.length).toBe(s.bands.length);
            },
          };
        },
      });

      edits.push({
        name: "band split",
        target: `${sc.product} ${JSON.stringify(sc.layer)} band ${sc.splitBand}`,
        mayTouch: () => sc.files,
        apply: async () => {
          const s = await scaleOf(scaleTarget);
          const b = s.bands[sc.splitBand];
          const at = Math.floor((b.lo! + b.hi!) / 2);
          const expected = expectedScale(scaleTarget, (sc_) => splitBand(sc_, sc.splitBand, at));
          const res = await ok("/api/scale/op", { target: scaleTarget, op: "split", args: { index: sc.splitBand, at }, baseHashes: s.hashes, label: "Split band" } satisfies ScaleOpRequest);
          return {
            res,
            check: async (_before, _after, changed) => {
              expect(changed.length).toBeGreaterThan(0);
              expect(changed, "exactly the files core's edit changes").toEqual([...expected.keys()].filter((f) => expected.get(f) !== readOriginal(f)).sort());
              for (const [f, text] of expected) expect(read(f), `exact bytes of ${f}`).toBe(text);
              const n = await scaleOf(scaleTarget);
              expect(n.bands.length, "one band more").toBe(s.bands.length + 1);
              expect(n.bands[sc.splitBand].hi).toBe(at);
              expect(n.bands[sc.splitBand + 1].lo).toBe(at);
              expect(n.bands[sc.splitBand].lo).toBe(b.lo);
              expect(n.bands[sc.splitBand + 1].hi).toBe(b.hi);
            },
          };
        },
      });

      const la = found.layer!;
      edits.push({
        name: "added layer",
        target: `${la.product} ${JSON.stringify(la.parent)}`,
        mayTouch: () => [la.product],
        apply: async () => {
          const f = await file(la.product);
          const arr = valueAt(parseJsonDoc(f.text!).value, la.parent) as JsonValue[];
          const r = addLayer(f.text!, la.parent, arr.length, { layer_type: "map", qid: NEW_LAYER_QID });
          if (!r.ok) throw new Error(r.reason);
          const expected = applyJsonEdits(f.text!, r.edits);
          expect(expected.ok).toBe(true);
          const res = await ok("/api/edit", { edits: [{ file: la.product, baseHash: f.hash!, json: r.edits }], label: "Add layer" } satisfies BatchEditRequest);
          return {
            res,
            check: async (_b, _a, changed) => {
              expect(changed).toEqual([la.product]);
              expect(read(la.product), "exactly core's edit").toBe((expected as { text: string }).text);
              const d = region(readOriginal(la.product), read(la.product));
              expect(d.added).toContain(NEW_LAYER_QID);
              expect(d.removed.trim().replace(/,$/, ""), "pure insertion").toBe("");
              expect((await product(la.product)).qids).toContain(NEW_LAYER_QID);
            },
          };
        },
      });

      const rn = found.rename!;
      edits.push({
        name: "qid rename",
        target: `${rn.product} qid ${rn.qid}`,
        mayTouch: () => [rn.product],
        apply: async () => {
          const f = await file(rn.product);
          const newQid = `${rn.qid}_renamed`;
          const lit = new RegExp(`("qid"\\s*:\\s*)"${rn.qid.replace(/[^\w]/g, "\\$&")}"`);
          const compact = f.compact!.text;
          expect(compact.match(new RegExp(lit.source, "g"))?.length, "qid written once in the compact text").toBe(1);
          const e = editsFromCompact(f.text!, compact.replace(lit, `$1"${newQid}"`));
          if (!e.ok) throw new Error(e.reason);
          expect(e.edits).toHaveLength(1);
          const res = await ok("/api/edit", { edits: [{ file: rn.product, baseHash: f.hash!, json: e.edits }], label: "Rename qid" } satisfies BatchEditRequest);
          return {
            res,
            check: async (_b, _a, changed) => {
              expect(changed).toEqual([rn.product]);
              const orig = readOriginal(rn.product);
              const m = new RegExp(lit.source).exec(orig);
              expect(m, "literal in the original").not.toBeNull();
              expect(read(rn.product), "exactly the qid string replaced").toBe(orig.slice(0, m!.index) + m![1] + JSON.stringify(newQid) + orig.slice(m!.index + m![0].length));
              expect((await product(rn.product)).qids).toContain(newQid);
            },
          };
        },
      });

      const va = found.variant!;
      const overrideKey = variantOverrideKey(va.qid, ["attributes", "opacity"]);
      edits.push({
        name: "variant override",
        target: `${va.product} variant 0 key ${overrideKey}`,
        mayTouch: () => [va.product],
        apply: async () => {
          const f = await file(va.product);
          const r = setVariantValue(f.text!, 0, overrideKey, "0.5");
          if (!r.ok) throw new Error(r.reason);
          const expected = applyJsonEdits(f.text!, r.edits);
          expect(expected.ok).toBe(true);
          const res = await ok("/api/edit", { edits: [{ file: va.product, baseHash: f.hash!, json: r.edits }], label: "Variant override" } satisfies BatchEditRequest);
          return {
            res,
            check: async (_b, _a, changed) => {
              expect(changed).toEqual([va.product]);
              expect(read(va.product), "exactly core's edit").toBe((expected as { text: string }).text);
              const root = parseJsonDoc(read(va.product)).value as { variants: { [k: string]: JsonValue }[] };
              expect(root.variants[0][overrideKey]).toBe("0.5");
              expect(region(readOriginal(va.product), read(va.product)).added).toContain(overrideKey);
            },
          };
        },
      });

      const sh = found.share!;
      const copyName = sh.include.replace(/\.json$/, `${COPY_SUFFIX}.json`);
      edits.push({
        name: "private copy of a shared include",
        target: `${sh.product} includes ${sh.include} (as json:${sh.ref}) -> ${copyName}`,
        mayTouch: () => [sh.product, sh.include],
        apply: async () => {
          const p = await file(sh.product);
          const inc = await file(sh.include);
          expect(fs.existsSync(path.join(copy, copyName))).toBe(false);
          const b = sh.ref.slice(sh.ref.lastIndexOf("/") + 1);
          const newRef = sh.ref.slice(0, sh.ref.length - b.length) + b.replace(/\.json$/, `${COPY_SUFFIX}.json`);
          const repoint: JsonEdit[] = [{ op: "set", path: sh.refPath, value: `json:${newRef}` }];
          const expected = applyJsonEdits(p.text!, repoint);
          expect(expected.ok).toBe(true);
          const res = await ok("/api/edit", { copies: [{ from: sh.include, to: copyName }], edits: [{ file: sh.product, baseHash: p.hash!, json: repoint }], label: "Private copy" } satisfies BatchEditRequest);
          return {
            res,
            lintMap: { [copyName]: sh.include },
            check: async (_b, _a, changed) => {
              expect(changed, "the product and the new copy").toEqual([sh.product, copyName].sort());
              expect(read(sh.product), "exactly the json: reference repointed").toBe((expected as { text: string }).text);
              expect(fs.readFileSync(path.join(copy, copyName)).equals(fs.readFileSync(path.join(copy, sh.include))), "copy is byte-identical to the include").toBe(true);
              const d = await product(sh.product);
              const sources = new Set<string>();
              for (const l of d.layers) walkOutline(l.outline, (n) => sources.add(n.source.file));
              expect(sources.has(copyName), "the product now resolves through the copy").toBe(true);
              expect(sources.has(sh.include), "…and no longer through the shared include").toBe(false);
            },
          };
        },
      });
    }

    const readOriginal = (rel: string): string => {
      // the original bytes: the copy's file as it was before any edit (kept in memory on first need)
      const c = originalText.get(rel);
      if (c !== undefined) return c;
      throw new Error(`unexpected file ${rel}: its original was not captured (it is not among the files the edit may touch)`);
    };
    const originalText = new Map<string, string>();
    /** Captures the text of the files an edit may touch, before it is applied. */
    const capture = (files: string[]) => {
      for (const f of files) if (!originalText.has(f) && fs.existsSync(path.join(copy, f))) originalText.set(f, read(f));
    };

    it("applies each edit, checks it, lints the touched files, and undoes it", async () => {
      define();
      expect(changedFiles(original, snapshotTree(copy))).toEqual([]);
      for (const e of edits) {
        console.log(`edit: ${e.name}: ${e.target}`);
        const may = e.mayTouch();
        capture(may);
        const before = snapshotTree(copy);
        const lintBefore = await time(`lint before: ${e.name}`, async () => lint(copy, may));
        const out = await time(`apply: ${e.name}`, () => e.apply());
        const after = snapshotTree(copy);
        const changed = changedFiles(before, after);
        expect(out.res.undoId, e.name).not.toBe("");
        await out.check(before, after, changed);
        // (b) no new lint problems in the touched files
        const lintAfter = await time(`lint after: ${e.name}`, async () => lint(copy, changed));
        for (const f of changed) {
          const from = out.lintMap?.[f] ?? f;
          expect(lintAfter[f], `${f} was linted`).toBeDefined();
          expect(lintBefore[from], `${from} was linted before`).toBeDefined();
          expect(newProblems(lintBefore[from], lintAfter[f]), `new lint problems in ${f}`).toEqual([]);
        }
        console.log(`  changed: ${changed.join(", ")}; lint before/after problems: ${changed.map((f) => `${lintBefore[out.lintMap?.[f] ?? f]?.length ?? "-"}/${lintAfter[f]?.length ?? "-"}`).join(" ")}`);
        // undo
        const u = await time(`undo: ${e.name}`, () => undo(out.res.undoId));
        expect(u.files.length, e.name).toBeGreaterThan(0);
        expect(changedFiles(original, snapshotTree(copy)), `${e.name} undone: the copy is as it was`).toEqual([]);
      }
    });

    it("stacks all edits, then undoes them in reverse", async () => {
      const ids: string[] = [];
      for (const e of edits) {
        const out = await time(`stacked apply: ${e.name}`, () => e.apply());
        ids.push(out.res.undoId);
      }
      expect(changedFiles(original, snapshotTree(copy)).length, "the stack changed the copy").toBeGreaterThan(0);
      for (const id of ids.reverse()) await time("stacked undo", () => undo(id));
      // (c)
      expect(changedFiles(original, snapshotTree(copy)), "after undoing everything the copy is byte-identical").toEqual([]);
      const none = await post("/api/undo", {});
      expect(none.status, "nothing left to undo").toBe(409);
    });
  });
}
