import { describe, expect, it } from "vitest";
import type { Issue, JsonValue, Origin } from "../src/types.js";
import { fromJson, toJson, type RNode } from "../src/resolve/rnode.js";
import {
  asciiLower,
  collectQids,
  expand,
  isReference,
  replaceReferences,
  splitPath,
  type Substitutions,
} from "../src/resolve/substitute.js";

const F = "/conf/wms/customers/fmi/products/p.json";
const O: Origin = { file: "/subst", path: [] };

const tree = (v: JsonValue) => fromJson(v, { file: F, path: [] });
const subs = (o: Record<string, JsonValue>): Substitutions => new Map(Object.entries(o));

function run(v: JsonValue, s: Record<string, JsonValue>, caseInsensitive?: boolean) {
  const n = tree(v);
  const issues: Issue[] = [];
  expand(n, subs(s), O, issues, caseInsensitive === undefined ? undefined : { caseInsensitive });
  return { n, json: toJson(n), issues };
}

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

const layered = { title: "T", views: [{ layers: [{ qid: "l1", parameter: "Temperature" }] }] };

describe("collectQids", () => {
  it("registers objects with a qid, lower-cased", () => {
    const n = tree({ a: { qid: "L1", x: 1 }, b: [{ qid: "v1" }] });
    const q = collectQids(n, []);
    expect([...q.keys()].sort()).toEqual(["l1", "v1"]);
    expect(q.get("l1")).toBe(child(n, "a"));
    expect(q.get("v1")).toBe(child(n, "b", 0));
  });
  it("case-sensitive mode keeps the qid as written", () => {
    expect([...collectQids(tree({ a: { qid: "L1" } }), [], false).keys()]).toEqual(["L1"]);
  });
  it("only ASCII is lower-cased (Fmi::ascii_tolower)", () => {
    expect(asciiLower("ÄBc")).toBe("Äbc");
    expect([...collectQids(tree({ a: { qid: "ÄB" } }), []).keys()]).toEqual(["Äb"]);
  });
  it("duplicate qid: the later one in sorted traversal wins", () => {
    const n = tree({ b: { qid: "x", k: "b" }, a: { qid: "x", k: "a" } });
    expect(collectQids(n, []).get("x")).toBe(child(n, "b"));
  });
  it("pre-order: a nested object with the same qid overwrites its parent", () => {
    const n = tree({ p: { qid: "x", c: { qid: "x" } } });
    expect(collectQids(n, []).get("x")).toBe(child(n, "p", "c"));
  });
  it("arrays in index order", () => {
    const n = tree([{ qid: "x" }, { qid: "x" }]);
    expect(collectQids(n, []).get("x")).toBe(child(n, 1));
  });
  it("invalid qids → qid-invalid, skipped; members still walked", () => {
    const issues: Issue[] = [];
    const n = tree({ a: { qid: 3, c: { qid: "ok" } }, b: { qid: "" }, c: { qid: "x.y" }, d: { qid: null } });
    const q = collectQids(n, issues);
    expect([...q.keys()]).toEqual(["ok"]);
    expect(issues.map((i) => [i.code, i.severity, i.path])).toEqual([
      ["qid-invalid", "error", ["a", "qid"]],
      ["qid-invalid", "error", ["b", "qid"]],
      ["qid-invalid", "error", ["c", "qid"]],
      ["qid-invalid", "error", ["d", "qid"]],
    ]);
    expect(issues[0].file).toBe(F);
  });
});

describe("isReference / splitPath", () => {
  it("isReference", () => {
    expect(isReference("ref:a")).toBe(true);
    expect(isReference("json:a.json")).toBe(true);
    expect(isReference("Json:a")).toBe(false);
    expect(isReference(3)).toBe(false);
    expect(isReference(["ref:a"])).toBe(false);
  });
  it("splitPath matches boost::split(is_any_of(\".\"), token_compress_on)", () => {
    // Verified against boost 1.x: see task-9 report.
    expect(splitPath("")).toEqual([""]);
    expect(splitPath("a")).toEqual(["a"]);
    expect(splitPath(".")).toEqual(["", ""]);
    expect(splitPath("..")).toEqual(["", ""]);
    expect(splitPath("...")).toEqual(["", ""]);
    expect(splitPath("a.b")).toEqual(["a", "b"]);
    expect(splitPath("a..b")).toEqual(["a", "b"]);
    expect(splitPath(".a")).toEqual(["", "a"]);
    expect(splitPath("..a")).toEqual(["", "a"]);
    expect(splitPath("a.")).toEqual(["a", ""]);
    expect(splitPath("a..")).toEqual(["a", ""]);
    expect(splitPath(".a.")).toEqual(["", "a", ""]);
    expect(splitPath("a...b.c")).toEqual(["a", "b", "c"]);
    expect(splitPath("a[0].b")).toEqual(["a[0]", "b"]);
  });
});

describe("expand", () => {
  it("qid-addressed, top-level and created paths", () => {
    const { json, issues } = run(layered, { "l1.parameter": "Precipitation", title: "X", "a.b.c": 5 });
    expect(issues).toEqual([]);
    expect(json).toEqual({
      title: "X",
      views: [{ layers: [{ qid: "l1", parameter: "Precipitation" }] }],
      a: { b: { c: 5 } },
    });
  });
  it("case: L1.Parameter with qid L1 → stored at layer 'parameter'", () => {
    const { json } = run({ layers: [{ qid: "L1", parameter: "T" }] }, { "L1.Parameter": "P" });
    expect(json).toEqual({ layers: [{ qid: "L1", parameter: "P" }] });
  });
  it("case: a top-level path is lower-cased too", () => {
    expect(run({}, { "Projection.XSize": 800 }).json).toEqual({ projection: { xsize: 800 } });
  });
  it("case-sensitive mode (Plugin stage 5) keeps names and qids as written", () => {
    const { json } = run({ layers: [{ qid: "L1", parameter: "T" }] }, { "L1.Parameter": "P", "l1.x": 1 }, false);
    expect(json).toEqual({ layers: [{ qid: "L1", parameter: "T", Parameter: "P" }], l1: { x: 1 } });
  });
  it("substitution named exactly as a qid → subst-matches-qid, skipped", () => {
    const { json, issues } = run(layered, { l1: { x: 1 }, title: "X" });
    expect(issues.map((i) => [i.code, i.severity])).toEqual([["subst-matches-qid", "error"]]);
    expect(json).toEqual({ ...layered, title: "X" });
  });
  it("references are not applied by expand", () => {
    expect(run(layered, { "l1.isobands": "json:isobands/b.json", "l1.r": "ref:x" }).json).toEqual(layered);
  });
  it("[n] is a literal key, not an index", () => {
    expect(run({ a: [1] }, { "a[0]": 2 }).json).toEqual({ a: [1], "a[0]": 2 });
  });
  it("applied in byte order of the original key (R13)", () => {
    // Sorted: "a" < "a.b", so a={c:2} is stored first and a.b=1 is then added to it.
    const m = new Map<string, JsonValue>([
      ["a.b", 1],
      ["a", { c: 2 }],
    ]);
    const n = tree({});
    expand(n, m, O, []);
    expect(toJson(n)).toEqual({ a: { c: 2, b: 1 } });
    // Insertion order would have given {a:{c:2}}.
    const m2 = new Map<string, JsonValue>([
      ["B", 1],
      ["b", 2],
    ]);
    const n2 = tree({});
    expand(n2, m2, O, []);
    expect(toJson(n2)).toEqual({ b: 2 }); // "B" < "b": "b" applied last
  });
  it("qids are collected once, before any substitution", () => {
    // "a" (sorted first) creates an object with qid "q"; "q.x" must not see it.
    expect(run({}, { a: { qid: "q" }, "q.x": 1 }).json).toEqual({ a: { qid: "q" }, q: { x: 1 } });
  });
  it("boost split edge cases: empty components are keys", () => {
    expect(run({}, { "a..b": 1 }).json).toEqual({ a: { b: 1 } });
    expect(run({}, { ".a": 1 }).json).toEqual({ "": { a: 1 } });
    expect(run({}, { "a.": 1 }).json).toEqual({ a: { "": 1 } });
    expect(run({ q: { qid: "l1" } }, { "l1.": 1 }).json).toEqual({ q: { qid: "l1", "": 1 } });
    expect(run({ q: { qid: "l1" } }, { "l1..x": 1 }).json).toEqual({ q: { qid: "l1", "": { x: 1 } } });
  });
  it("a null on the path becomes an object (jsoncpp)", () => {
    expect(run({ a: null }, { "a.b": 1 }).json).toEqual({ a: { b: 1 } });
  });
  it("existing non-object on the path → subst-not-object, skipped", () => {
    const { json, issues } = run({ a: { b: 5 }, c: [1] }, { "a.b.c": 1, "c.d": 2, title: "X" });
    expect(issues.map((i) => [i.code, i.severity])).toEqual([
      ["subst-not-object", "error"],
      ["subst-not-object", "error"],
    ]);
    expect(json).toEqual({ a: { b: 5 }, c: [1], title: "X" });
  });
  it("root that is not an object → subst-not-object", () => {
    const { json, issues } = run([1], { title: "X" });
    expect(issues.map((i) => i.code)).toEqual(["subst-not-object"]);
    expect(json).toEqual([1]);
  });
  it("the last component replaces an existing non-object", () => {
    expect(run({ a: { b: 5 } }, { "a.b": { c: 1 } }).json).toEqual({ a: { b: { c: 1 } } });
  });
  it("stored and created nodes get via: substitution", () => {
    const { n } = run(layered, { "l1.parameter": "P", "a.b": { c: 1 } });
    expect(child(n, "views", 0, "layers", 0, "parameter").origin).toEqual({ ...O, via: "substitution" });
    expect(child(n, "a").origin.via).toBe("substitution");
    expect(child(n, "a", "b").origin.via).toBe("substitution");
    expect(child(n, "a", "b", "c").origin.via).toBe("substitution");
    expect(child(n, "title").origin).toEqual({ file: F, path: ["title"] });
  });
});

describe("replaceReferences", () => {
  it("applies only ref: and json: values", () => {
    const n = tree(layered);
    const issues: Issue[] = [];
    replaceReferences(n, subs({ "l1.isobands": "json:isobands/b.json", "l1.x": "ref:a", title: "X" }), O, issues);
    expect(issues).toEqual([]);
    expect(toJson(n)).toEqual({
      title: "T",
      views: [{ layers: [{ qid: "l1", parameter: "Temperature", isobands: "json:isobands/b.json", x: "ref:a" }] }],
    });
  });
  it("is case-insensitive by default", () => {
    const n = tree({ q: { qid: "L1" } });
    replaceReferences(n, subs({ "L1.IsoBands": "json:b.json" }), O, []);
    expect(toJson(n)).toEqual({ q: { qid: "L1", isobands: "json:b.json" } });
  });
});

describe("SubstituteOptions keyOrigin / onStore", () => {
  it("keyOrigin gives each key's issues and stored nodes their own origin", () => {
    const n = tree(layered);
    const issues: Issue[] = [];
    const keyOrigin = (key: string): Origin => ({ file: "/v", path: ["variants", 0, key] });
    expand(n, subs({ "l1.parameter": "P", l1: 1 }), O, issues, { keyOrigin });
    expect(issues.map((i) => [i.code, i.file, i.path])).toEqual([["subst-matches-qid", "/v", ["variants", 0, "l1"]]]);
    expect(child(n, "views", 0, "layers", 0, "parameter").origin).toEqual({
      file: "/v",
      path: ["variants", 0, "l1.parameter"],
      via: "substitution",
    });
  });
  it("without keyOrigin the origin argument is used", () => {
    const n = tree({});
    expand(n, subs({ a: 1 }), O, []);
    expect(child(n, "a").origin).toEqual({ ...O, via: "substitution" });
  });
  it("onStore sees key, qid (or undefined), target and lower-cased path, in byte order, before the store", () => {
    const n = tree(layered);
    const seen: [string, string | undefined, JsonValue, string][] = [];
    const onStore = (key: string, qid: string | undefined, target: RNode, path: string) =>
      seen.push([key, qid, toJson(target), path]);
    expand(n, subs({ "L1.Parameter": "P", "a.b": 1, "l1.isobands": "json:x", l1: 2 }), O, [], { onStore });
    expect(seen).toEqual([
      ["L1.Parameter", "l1", { qid: "l1", parameter: "Temperature" }, "parameter"],
      // the root as it is at that moment: the earlier key has been stored already
      ["a.b", undefined, { ...layered, views: [{ layers: [{ qid: "l1", parameter: "P" }] }] }, "a.b"],
    ]);
  });
  it("replaceReferences calls onStore for reference values only", () => {
    const n = tree(layered);
    const keys: string[] = [];
    replaceReferences(n, subs({ "l1.isobands": "json:x", "l1.parameter": "P" }), O, [], { onStore: (k) => keys.push(k) });
    expect(keys).toEqual(["l1.isobands"]);
  });
});
