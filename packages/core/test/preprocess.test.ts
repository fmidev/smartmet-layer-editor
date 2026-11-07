import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { memFs } from "../src/fs.js";
import type { Issue, JsonValue, Origin } from "../src/types.js";
import { cloneNode, fromJson, sortedKeys, toJson, type RNode } from "../src/resolve/rnode.js";
import { compareBytes } from "../src/util/compare.js";
import { dereference, loadJsonFile, preprocess } from "../src/resolve/preprocess.js";

/** An origin without its text span (offset / length), which these tests do not check. */
const noSpan = ({ offset: _o, length: _l, ...o }: Origin) => o;

const R = "/conf/wms";
const L = `${R}/customers/fmi/layers`;
const P = `${L}/prod.json`;

function child(n: RNode, ...path: (string | number)[]): RNode {
  let cur = n;
  for (const k of path) {
    if (typeof k === "number") {
      if (cur.kind !== "array") throw new Error("not array");
      cur = cur.items[k];
    } else {
      if (cur.kind !== "object") throw new Error("not object");
      cur = cur.entries.get(k)!;
    }
  }
  return cur;
}

function load(files: Record<string, string | object>) {
  const { fs } = fixture(files);
  const issues: Issue[] = [];
  const root = loadJsonFile(fs, P, issues)!;
  return { fs, issues, root, ctx: { fs, rootPath: R, layersPath: L } };
}

describe("RNode", () => {
  it("toJson(fromJson(x)) round-trips", () => {
    const x: JsonValue = { a: [1, "s", null, true, { b: [] }], c: {}, d: { e: { f: -1.5 } } };
    expect(toJson(fromJson(x, { file: "f", path: [] }))).toEqual(x);
  });
  it("fromJson extends origin paths", () => {
    const n = fromJson({ a: [0, { b: 1 }] }, { file: "f", path: ["x"] });
    expect(noSpan(child(n, "a", 1, "b").origin)).toEqual({ file: "f", path: ["x", "a", 1, "b"] });
  });
  it("entries keep file order, sortedKeys sorts", () => {
    const n = fromJson({ b: 1, a: 2, B: 3 }, { file: "f", path: [] });
    if (n.kind !== "object") throw new Error();
    expect([...n.entries.keys()]).toEqual(["b", "a", "B"]);
    expect(sortedKeys(n)).toEqual(["B", "a", "b"]);
  });
  it("compareBytes is UTF-8 byte order (code point order)", () => {
    expect(compareBytes("\uffff", "\u{1F600}")).toBeLessThan(0);
    expect(compareBytes("B", "a")).toBeLessThan(0);
    expect(compareBytes("a", "ab")).toBeLessThan(0);
    expect(compareBytes("x", "x")).toBe(0);
    expect(compareBytes("\u00e4", "z")).toBeGreaterThan(0);
  });
  it("sortedKeys uses byte order beyond the BMP", () => {
    const n = fromJson({ "\u{1F600}": 1, "\uffff": 2, x: 3 }, { file: "f", path: [] });
    if (n.kind !== "object") throw new Error();
    expect(sortedKeys(n)).toEqual(["x", "\uffff", "\u{1F600}"]);
  });
  it("cloneNode is deep", () => {
    const n = fromJson({ a: [1] }, { file: "f", path: [] });
    const c = cloneNode(n);
    (child(c, "a") as RNode & { kind: "array" }).items.push(fromJson(2, { file: "g", path: [] }));
    child(c, "a").origin.path.push("zzz");
    expect(toJson(n)).toEqual({ a: [1] });
    expect(child(n, "a").origin.path).toEqual(["a"]);
  });
});

describe("loadJsonFile", () => {
  it("missing file → undefined", () => {
    const { fs } = fixture({});
    const issues: Issue[] = [];
    expect(loadJsonFile(fs, "/conf/x.json", issues)).toBeUndefined();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "error", code: "file-missing", file: "/conf/x.json" });
  });
  it("a file that is not valid UTF-8 → undefined + file-not-utf8 (not file-missing)", () => {
    const fs = memFs({ "/conf/x.json": new Uint8Array([0x22, 0xff, 0x22]) });
    const issues: Issue[] = [];
    expect(loadJsonFile(fs, "/conf/x.json", issues)).toBeUndefined();
    expect(issues).toEqual([expect.objectContaining({ severity: "error", code: "file-not-utf8", file: "/conf/x.json" })]);
  });
  it("syntax error → undefined + json-syntax", () => {
    const { fs } = fixture({ "x.json": "{ a: }" });
    const issues: Issue[] = [];
    expect(loadJsonFile(fs, "/conf/x.json", issues)).toBeUndefined();
    expect(issues.some((i) => i.code === "json-syntax" && i.file === "/conf/x.json")).toBe(true);
  });
  it("trailing comma → value + warning", () => {
    const { fs } = fixture({ "x.json": '{ "a": 1, }' });
    const issues: Issue[] = [];
    const n = loadJsonFile(fs, "/conf/x.json", issues)!;
    expect(toJson(n)).toEqual({ a: 1 });
    expect(noSpan(n.origin)).toEqual({ file: "/conf/x.json", path: [] });
    expect(issues.map((i) => i.code)).toEqual(["trailing-comma"]);
  });
});

describe("preprocess", () => {
  it("replaces includes, nested includes, with origins", () => {
    const { root, ctx, issues } = load({
      "wms/customers/fmi/layers/prod.json": { layers: [{ isobands: "json:isobands/t.json" }] },
      "wms/resources/layers/isobands/t.json": { list: [{ lo: 0, hi: 1 }], extra: "json:x.json" },
      "wms/x.json": { y: 1 },
    });
    const out = preprocess(root, ctx, issues);
    expect(out).toBe(root);
    expect(issues).toEqual([]);
    expect(toJson(root)).toEqual({ layers: [{ isobands: { list: [{ lo: 0, hi: 1 }], extra: { y: 1 } } }] });
    const T = `${R}/resources/layers/isobands/t.json`;
    expect(noSpan(child(root, "layers", 0, "isobands").origin)).toEqual({ file: T, path: [], via: "include" });
    expect(noSpan(child(root, "layers", 0, "isobands", "list", 0, "hi").origin)).toEqual({ file: T, path: ["list", 0, "hi"] });
    expect(noSpan(child(root, "layers", 0, "isobands", "extra").origin)).toEqual({ file: `${R}/x.json`, path: [], via: "include" });
    expect(noSpan(child(root, "layers", 0, "isobands", "extra", "y").origin)).toEqual({ file: `${R}/x.json`, path: ["y"] });
    expect(noSpan(child(root, "layers", 0).origin)).toEqual({ file: P, path: ["layers", 0] });
  });

  it("root that is itself an include string is replaced and returned", () => {
    const { fs } = fixture({ "wms/x.json": { y: 1 } });
    const issues: Issue[] = [];
    const out = preprocess(fromJson("json:x.json", { file: P, path: [] }), { fs, rootPath: R, layersPath: L }, issues);
    expect(toJson(out)).toEqual({ y: 1 });
    expect(noSpan(out.origin)).toEqual({ file: `${R}/x.json`, path: [], via: "include" });
  });

  it("include-missing", () => {
    const { root, ctx, issues } = load({ "wms/customers/fmi/layers/prod.json": { a: { b: "json:nope.json" } } });
    preprocess(root, ctx, issues);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "error", code: "include-missing", file: P, path: ["a", "b"] });
    expect(toJson(root)).toEqual({ a: { b: "json:nope.json" } });
  });

  it("include-cycle reported once, no infinite loop", () => {
    const { root, ctx, issues } = load({
      "wms/customers/fmi/layers/prod.json": { a: "json:/a.json" },
      "wms/a.json": { b: "json:/b.json" },
      "wms/b.json": { a: "json:/a.json" },
    });
    preprocess(root, ctx, issues);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "error", code: "include-cycle", file: `${R}/b.json`, path: ["a"] });
    expect(toJson(root)).toEqual({ a: { b: { a: "json:/a.json" } } });
  });

  it("include found by isFile but unreadable → file-missing, string kept", () => {
    const { fs: base } = fixture({ "wms/customers/fmi/layers/prod.json": { a: "json:/x.json" }, "wms/x.json": { y: 1 } });
    const fs = {
      ...base,
      readText: (abs: string) => (abs === `${R}/x.json` ? undefined : base.readText(abs)),
      readBytes: (abs: string) => (abs === `${R}/x.json` ? undefined : base.readBytes!(abs)),
    };
    const issues: Issue[] = [];
    const root = loadJsonFile(fs, P, issues)!;
    preprocess(root, { fs, rootPath: R, layersPath: L }, issues);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "error", code: "file-missing", file: `${R}/x.json` });
    expect(toJson(root)).toEqual({ a: "json:/x.json" });
  });

  it("same broken file included twice reports its json-syntax issue once", () => {
    const { root, ctx, issues } = load({
      "wms/customers/fmi/layers/prod.json": { a: "json:/x.json", b: "json:/x.json" },
      "wms/x.json": "{ broken",
    });
    preprocess(root, ctx, issues);
    const syntax = issues.filter((i) => i.code === "json-syntax");
    expect(syntax.length).toBeGreaterThan(0);
    expect(new Set(syntax.map((i) => JSON.stringify(i))).size).toBe(syntax.length);
    const { root: r1, ctx: c1, issues: i1 } = load({
      "wms/customers/fmi/layers/prod.json": { a: "json:/x.json" },
      "wms/x.json": "{ broken",
    });
    preprocess(r1, c1, i1);
    expect(syntax).toEqual(i1.filter((i) => i.code === "json-syntax"));
  });

  it("include-cycle at the root of an included file has path []", () => {
    const { root, ctx, issues } = load({
      "wms/customers/fmi/layers/prod.json": { a: "json:/a.json" },
      "wms/a.json": '"json:/a.json"',
    });
    preprocess(root, ctx, issues);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "include-cycle", file: `${R}/a.json`, path: [] });
    expect(toJson(root)).toEqual({ a: "json:/a.json" });
    expect(noSpan(child(root, "a").origin)).toEqual({ file: `${R}/a.json`, path: [], via: "include" });
  });

  it("product including itself is a cycle", () => {
    const { root, ctx, issues } = load({ "wms/customers/fmi/layers/prod.json": { a: "json:prod.json" } });
    preprocess(root, ctx, issues);
    expect(issues.map((i) => i.code)).toEqual(["include-cycle"]);
    expect(toJson(root)).toEqual({ a: "json:prod.json" });
  });

  it("same file included in siblings is not a cycle", () => {
    const { root, ctx, issues } = load({
      "wms/customers/fmi/layers/prod.json": { a: "json:/x.json", b: ["json:/x.json"] },
      "wms/x.json": { y: 1 },
    });
    preprocess(root, ctx, issues);
    expect(issues).toEqual([]);
    expect(toJson(root)).toEqual({ a: { y: 1 }, b: [{ y: 1 }] });
    expect(child(root, "a")).not.toBe(child(root, "b", 0));
  });

  it("included file with syntax error keeps the string and reports json-syntax", () => {
    const { root, ctx, issues } = load({
      "wms/customers/fmi/layers/prod.json": { a: "json:/x.json" },
      "wms/x.json": "{ broken",
    });
    preprocess(root, ctx, issues);
    expect(issues.some((i) => i.code === "json-syntax" && i.file === `${R}/x.json`)).toBe(true);
    expect(toJson(root)).toEqual({ a: "json:/x.json" });
  });
});

describe("dereference", () => {
  const f = (v: JsonValue) => fromJson(v, { file: P, path: [] });

  it("resolves ref:a.b[1].c with origins", () => {
    const root = f({ a: { b: [0, { c: { d: 7 } }] }, x: "ref:a.b[1].c" });
    const issues: Issue[] = [];
    expect(dereference(root, issues)).toBe(root);
    expect(issues).toEqual([]);
    expect(toJson(root)).toEqual({ a: { b: [0, { c: { d: 7 } }] }, x: { d: 7 } });
    expect(noSpan(child(root, "x").origin)).toEqual({ file: P, path: ["a", "b", 1, "c"], via: "ref" });
    expect(noSpan(child(root, "x", "d").origin)).toEqual({ file: P, path: ["a", "b", 1, "c", "d"] });
    // target untouched by via
    expect(noSpan(child(root, "a", "b", 1, "c").origin)).toEqual({ file: P, path: ["a", "b", 1, "c"] });
    expect(child(root, "x")).not.toBe(child(root, "a", "b", 1, "c"));
  });

  it("ref-missing", () => {
    const root = f({ a: { b: 1 }, y: ["ref:missing.x"] });
    const issues: Issue[] = [];
    dereference(root, issues);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "error", code: "ref-missing", file: P, path: ["y", 0] });
    expect(toJson(root)).toEqual({ a: { b: 1 }, y: ["ref:missing.x"] });
  });

  it("wrong type, out of range and null targets are ref-missing", () => {
    const root = f({ a: [1], n: null, p: "ref:a.x", q: "ref:a[5]", r: "ref:n", s: "ref:a[0].z" });
    const issues: Issue[] = [];
    dereference(root, issues);
    expect(issues.map((i) => i.path)).toEqual([["p"], ["q"], ["r"], ["s"]]);
    expect(issues.every((i) => i.code === "ref-missing")).toBe(true);
  });

  it("sorted order, no re-dereference", () => {
    const root = f({ b: "ref:c", a: "ref:b", c: 5 });
    const issues: Issue[] = [];
    dereference(root, issues);
    expect(issues).toEqual([]);
    expect(toJson(root)).toEqual({ b: 5, a: "ref:c", c: 5 });
    expect(JSON.stringify(toJson(root))).toBe('{"b":5,"a":"ref:c","c":5}');
  });

  it("jsoncpp path quirks: ref: alone is the root, stray ] skipped, [%] pushes nothing", () => {
    const root = f({ a: { b: "ref:" }, c: ["x", "y"], d: "ref:c[1]]", e: "ref:c[%]" });
    const issues: Issue[] = [];
    dereference(root, issues);
    expect(issues).toEqual([]);
    // "%" starts no segment mid-key: "ref:a%" would look up the key "a%".
    expect(toJson(root)).toEqual({ a: { b: { a: { b: "ref:" }, c: ["x", "y"], d: "ref:c[1]]", e: "ref:c[%]" } }, c: ["x", "y"], d: "y", e: ["x", "y"] });
  });

  it("sorted order beyond the BMP matches jsoncpp", () => {
    const root = f({ "\uffff": "ref:\u{1F600}", "\u{1F600}": "ref:x", x: 9 });
    dereference(root, []);
    expect(toJson(root)).toEqual({ "\uffff": "ref:x", "\u{1F600}": 9, x: 9 });
  });

  it("sees partially dereferenced root", () => {
    // a is processed first and becomes 5; then b resolves to the new a.
    const root = f({ b: "ref:a", a: "ref:c", c: 5 });
    dereference(root, []);
    expect(toJson(root)).toEqual({ b: 5, a: 5, c: 5 });
  });
});
