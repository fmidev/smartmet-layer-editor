// Spec §9 (b): scripted edits on deterministic samples of the real checkout change exactly the
// edited node's lines, re-parse to the intended value and add no lint problems.
//
// Sampling: for each edit kind the eligible files are listed in sorted path order and every k-th
// is taken (k = floor(eligible / 50)), 50 files per kind (all of them when fewer are eligible).
// Each edit is written next to its original as `<name>.edited-<kind>.<ext>`, so that every edit
// is linted on its own while the checkout's own eslint / stylelint run only twice per file type:
// once over the originals and once over all edited files, with JSON output compared per file.
import * as fs from "node:fs";
import * as path from "node:path";
import postcss, { type Declaration, type Rule } from "postcss";
import { expect, it } from "vitest";
import type { Node } from "jsonc-parser";
import { applyCssEdits, applyJsonEdits, parseCssDoc, parseJsonDoc, type CssEdit, type JsonEdit } from "../../src/index.js";
import type { JsonPath, JsonValue } from "../../src/types.js";
import {
  checkoutSuite,
  containers,
  dataFiles,
  deepEqual,
  eslintCounts,
  getAt,
  rel,
  sample,
  scalarLeaves,
  stylelintCounts,
  type LintCounts,
} from "./setup.js";

const PER_KIND = 50;

/** One planned edit: what to apply, which old lines may change, how many new lines may replace them. */
interface Plan {
  kind: string;
  file: string;
  /** 0-based inclusive line range of the original that the edit may touch */
  from: number;
  to: number;
  /** maximum number of lines that may replace that range */
  maxNewLines: number;
  apply: (text: string) => { ok: true; text: string } | { ok: false; reason: string };
  /** checks the re-parsed result; returns a problem description or undefined */
  verify: (oldText: string, newText: string) => string | undefined;
  describe: string;
}

const lineAt = (text: string, offset: number) => {
  let n = 0;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
};
const startLine = (t: string, n: Node) => lineAt(t, n.offset);
const endLine = (t: string, n: Node) => lineAt(t, n.offset + n.length);

/** The edit changed only lines from..to of the old text, replaced by at most maxNew lines. */
function linesConfined(oldText: string, newText: string, from: number, to: number, maxNew: number): string | undefined {
  const o = oldText.split("\n");
  const n = newText.split("\n");
  const pre = o.slice(0, from);
  const suf = o.slice(to + 1);
  if (n.length < pre.length + suf.length) return `new text has too few lines (${n.length})`;
  for (let i = 0; i < pre.length; i++) if (n[i] !== pre[i]) return `line ${i + 1} changed, outside lines ${from + 1}-${to + 1}`;
  for (let i = 0; i < suf.length; i++)
    if (n[n.length - 1 - i] !== suf[suf.length - 1 - i]) return `old line ${o.length - i} changed, outside lines ${from + 1}-${to + 1}`;
  const middle = n.length - pre.length - suf.length;
  if (middle > maxNew) return `${middle} lines replace lines ${from + 1}-${to + 1}, at most ${maxNew} expected`;
  return undefined;
}

/** Same edit on the plain value. */
function expected(value: JsonValue, e: JsonEdit): JsonValue {
  const root = structuredClone(value);
  const parentPath = e.op === "insert" ? e.path : e.path.slice(0, -1);
  const parent = getAt(root, parentPath) as Record<string | number, JsonValue> & JsonValue[];
  if (e.op === "insert") parent.splice(e.index, 0, e.value);
  else if (e.op === "remove") {
    if (Array.isArray(parent)) parent.splice(e.path[e.path.length - 1] as number, 1);
    else delete parent[e.path[e.path.length - 1]];
  } else parent[e.path[e.path.length - 1]] = e.value;
  return root;
}

function jsonPlan(kind: string, file: string, e: JsonEdit, from: number, to: number, maxNewLines: number): Plan {
  return {
    kind,
    file,
    from,
    to,
    maxNewLines,
    describe: JSON.stringify(e),
    apply: (t) => {
      const r = applyJsonEdits(t, [e]);
      return r.ok ? (r.changed ? r : { ok: false, reason: "edit reported no change" }) : r;
    },
    verify: (o, n) => {
      const before = parseJsonDoc(o);
      const after = parseJsonDoc(n);
      if (after.issues.some((i) => i.code === "json-syntax")) return "result does not parse";
      return deepEqual(after.value, expected(before.value as JsonValue, e)) ? undefined : "re-parsed value differs from the intended value";
    },
  };
}

/** Change the first number (else string) leaf. */
function planScalar(file: string, text: string, tree: Node): Plan | undefined {
  const leaves = scalarLeaves(tree).filter((l) => !l.viaDuplicateKey);
  const leaf = leaves.find((l) => l.node.type === "number") ?? leaves.find((l) => l.node.type === "string");
  if (!leaf) return undefined;
  const v = leaf.node.value as number | string;
  const value = typeof v === "number" ? v + 1 : v + "-edited";
  const l = startLine(text, leaf.node);
  return jsonPlan("scalar", file, { op: "set", path: leaf.path, value }, l, endLine(text, leaf.node), 1);
}

/** Append a band to the first `isobands` array of objects. */
function planBand(file: string, text: string, tree: Node): Plan | undefined {
  const c = containers(tree).find(
    (x) =>
      !x.viaDuplicateKey &&
      x.node.type === "array" &&
      x.path[x.path.length - 1] === "isobands" &&
      (x.node.children ?? []).length > 0 &&
      x.node.children!.every((b) => b.type === "object"),
  );
  if (!c) return undefined;
  const items = c.node.children!;
  const last = items[items.length - 1];
  const hi = (last.children ?? []).find((p) => p.children?.[0]?.value === "hilimit")?.children?.[1]?.value;
  const lo = typeof hi === "number" ? hi : 1000;
  const band: JsonValue = { qid: "editor-test-band", lolimit: lo, hilimit: lo + 1 };
  const serializedLines = JSON.stringify(band, null, 2).split("\n").length;
  const from = startLine(text, last);
  const to = endLine(text, c.node);
  return jsonPlan("band", file, { op: "insert", path: c.path, index: items.length, value: band }, from, to, to - from + 1 + serializedLines);
}

/** Remove the last element of the first non-empty array. */
function planRemoveLast(file: string, text: string, tree: Node): Plan | undefined {
  const c = containers(tree).find((x) => !x.viaDuplicateKey && x.node.type === "array" && (x.node.children ?? []).length > 0);
  if (!c) return undefined;
  const items = c.node.children!;
  const prev = items.length > 1 ? items[items.length - 2] : undefined;
  // The comma after the previous element may go, so its last line may change.
  const from = prev ? endLine(text, prev) : startLine(text, c.node);
  const to = endLine(text, c.node);
  return jsonPlan("remove-last", file, { op: "remove", path: [...c.path, items.length - 1] }, from, to, to - from + 1);
}

/**
 * Add the variant override `l1.parameter` to the first variant that lacks it; when every variant
 * has one, change the first variant's value in place.
 */
function planVariant(file: string, text: string, tree: Node): Plan | undefined {
  const variants = containers(tree).filter((x) => !x.viaDuplicateKey && x.path.length === 2 && x.path[0] === "variants" && x.node.type === "object");
  if (variants.length === 0) return undefined;
  const keyOf = (v: Node) => (v.children ?? []).find((p) => p.children?.[0]?.value === "l1.parameter")?.children?.[1];
  const target = variants.find((v) => keyOf(v.node) === undefined);
  if (target === undefined) {
    const v = variants[0];
    const old = keyOf(v.node)!;
    const value = old.value === "Temperature" ? "Pressure" : "Temperature";
    return jsonPlan("variant", file, { op: "set", path: [...v.path, "l1.parameter"], value }, startLine(text, old), endLine(text, old), 1);
  }
  const props = target.node.children ?? [];
  // The new member follows the last one, which gains a comma; the closing brace may move down.
  const from = props.length ? endLine(text, props[props.length - 1]) : startLine(text, target.node);
  const to = endLine(text, target.node);
  return jsonPlan("variant", file, { op: "set", path: [...target.path, "l1.parameter"], value: "Temperature" }, from, to, to - from + 2);
}

/** Change the fill colour of the first unambiguous class rule with exactly one fill. */
function planCss(file: string, text: string): Plan | undefined {
  const doc = parseCssDoc(text);
  if (doc.issues.length) return undefined;
  const root = postcss.parse(text, { from: undefined });
  const byClass = new Map<string, Rule[]>();
  root.each((n) => {
    if (n.type !== "rule") return;
    const m = /^\.([\w-]+)$/.exec(n.selector);
    if (m) byClass.set(m[1], [...(byClass.get(m[1]) ?? []), n]);
  });
  for (const [cls, rules] of byClass) {
    if (rules.length !== 1) continue;
    const fills: Declaration[] = [];
    rules[0].each((d) => {
      if (d.type === "decl" && d.prop.toLowerCase() === "fill") fills.push(d);
    });
    if (fills.length !== 1 || fills[0].raws.value) continue;
    const d = fills[0];
    const value = d.value === "#123456" ? "#654321" : "#123456";
    const from = d.source!.start!.line - 1;
    const to = d.source!.end!.line - 1;
    const edit: CssEdit = { op: "setDecl", className: cls, prop: "fill", value };
    return {
      kind: "css-fill",
      file,
      from,
      to,
      maxNewLines: to - from + 1,
      describe: JSON.stringify(edit),
      apply: (t) => {
        const r = applyCssEdits(t, [edit]);
        return r.ok ? (r.changed ? r : { ok: false, reason: "edit reported no change" }) : r;
      },
      verify: (o, n) => {
        const before = parseCssDoc(o).rules.map(({ line: _l, ...r }) => r);
        const after = parseCssDoc(n);
        if (after.issues.length) return "result does not parse";
        const want = before.map((r) => (r.className === cls ? { ...r, decls: { ...r.decls, fill: value } } : r));
        return deepEqual(after.rules.map(({ line: _l, ...r }) => r), want) ? undefined : "re-parsed rules differ from the intended rules";
      },
    };
  }
  return undefined;
}

const editedName = (file: string, kind: string) => {
  const ext = path.extname(file);
  return file.slice(0, -ext.length) + `.edited-${kind}${ext}`;
};

checkoutSuite("whole checkout: scripted edits (§9 b)", (dir) => {
  it("edits touch only the edited node, re-parse as intended and add no lint problems", () => {
    const copy = dir();
    const jsonFiles = dataFiles(copy, ".json");
    const cssFiles = dataFiles(copy, ".css");

    const planners: [string, (f: string, t: string, n: Node) => Plan | undefined][] = [
      ["scalar", planScalar],
      ["band", planBand],
      ["remove-last", planRemoveLast],
      ["variant", planVariant],
    ];
    const plans: Plan[] = [];
    const parsed = new Map<string, { text: string; tree: Node }>();
    for (const f of jsonFiles) {
      const text = fs.readFileSync(f, "utf8");
      const doc = parseJsonDoc(text);
      if (doc.tree && !doc.issues.some((i) => i.code === "json-syntax")) parsed.set(f, { text, tree: doc.tree });
    }
    const counts: string[] = [];
    for (const [kind, plan] of planners) {
      const eligible = [...parsed].map(([f, { text, tree }]) => plan(f, text, tree)).filter((p): p is Plan => p !== undefined);
      const chosen = sample(eligible, PER_KIND);
      counts.push(`${kind}: ${chosen.length} of ${eligible.length} eligible`);
      plans.push(...chosen);
    }
    const cssEligible = cssFiles.map((f) => planCss(f, fs.readFileSync(f, "utf8"))).filter((p): p is Plan => p !== undefined);
    const cssChosen = sample(cssEligible, PER_KIND);
    counts.push(`css-fill: ${cssChosen.length} of ${cssEligible.length} eligible`);
    plans.push(...cssChosen);
    console.log(`scripted edits: ${counts.join(", ")}`);

    const refused: string[] = [];
    const spread: string[] = [];
    const wrongValue: string[] = [];
    const written: { plan: Plan; edited: string }[] = [];
    for (const p of plans) {
      const where = `[${p.kind}] ${rel(copy, p.file)} ${p.describe}`;
      const old = fs.readFileSync(p.file, "utf8");
      const r = p.apply(old);
      if (!r.ok) {
        refused.push(`${where}: ${r.reason}`);
        continue;
      }
      const confined = linesConfined(old, r.text, p.from, p.to, p.maxNewLines);
      if (confined) spread.push(`${where}: ${confined}`);
      const bad = p.verify(old, r.text);
      if (bad) wrongValue.push(`${where}: ${bad}`);
      const edited = editedName(p.file, p.kind);
      fs.writeFileSync(edited, r.text);
      written.push({ plan: p, edited });
    }

    // Canaries prove each linter really checks files written this way (a silent no-op would pass).
    const jsonCanary = path.join(copy, "wms", "canary.edited-lint.json");
    const cssCanary = path.join(copy, "wms", "canary.edited-lint.css");
    fs.writeFileSync(jsonCanary, '{\n    "a": 1,\n}\n');
    fs.writeFileSync(cssCanary, ".a { fill: #12; }\n");

    // Lint: one run over the originals, one over the edited files, per linter.
    const lintMore: string[] = [];
    const compare = (items: typeof written, before: LintCounts, after: LintCounts) => {
      for (const { plan, edited } of items) {
        const b = before.get(plan.file)!;
        const a = after.get(edited)!;
        if (a > b) lintMore.push(`[${plan.kind}] ${rel(copy, plan.file)} ${plan.describe}: ${b} lint problems before, ${a} after`);
      }
    };
    const jsonWritten = written.filter((w) => w.plan.kind !== "css-fill");
    const cssWritten = written.filter((w) => w.plan.kind === "css-fill");
    const uniq = (xs: string[]) => [...new Set(xs)];
    const eslintAfter = eslintCounts(copy, [jsonCanary, ...jsonWritten.map((w) => w.edited)]);
    const stylelintAfter = stylelintCounts(copy, [cssCanary, ...cssWritten.map((w) => w.edited)]);
    expect(eslintAfter.get(jsonCanary), "eslint finds the canary's indentation and trailing comma").toBeGreaterThanOrEqual(2);
    expect(stylelintAfter.get(cssCanary), "stylelint finds the canary's invalid hex colour").toBeGreaterThanOrEqual(1);
    const total = (c: LintCounts, files: string[]) => files.reduce((n, f) => n + c.get(f)!, 0);
    console.log(
      `lint problems in edited files: eslint ${total(eslintAfter, jsonWritten.map((w) => w.edited))}, ` +
        `stylelint ${total(stylelintAfter, cssWritten.map((w) => w.edited))}`,
    );
    compare(jsonWritten, eslintCounts(copy, uniq(jsonWritten.map((w) => w.plan.file))), eslintAfter);
    compare(cssWritten, stylelintCounts(copy, uniq(cssWritten.map((w) => w.plan.file))), stylelintAfter);

    expect(refused, "edits refused").toEqual([]);
    expect(spread, "edits that touched lines outside the edited node").toEqual([]);
    expect(wrongValue, "edits whose result does not re-parse to the intended value").toEqual([]);
    expect(lintMore, "edits that added lint problems").toEqual([]);
    expect(written.length).toBeGreaterThanOrEqual(4 * PER_KIND);
  });
});
