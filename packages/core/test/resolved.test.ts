import { describe, expect, it } from "vitest";
import { formatResolved } from "../src/format/resolved.js";
import { fromJson, toJson, type RNode } from "../src/resolve/rnode.js";
import type { JsonPath } from "../src/types.js";

const origin = { file: "wms/a.json", path: [] as JsonPath };
const at = (n: RNode, path: JsonPath): RNode =>
  path.reduce<RNode>((c, k) => (c.kind === "object" ? c.entries.get(k as string)! : c.kind === "array" ? c.items[k as number] : c), n);

describe("formatResolved", () => {
  it("layout follows the compact rules", () => {
    const node = fromJson({ a: 1, b: [1, 2], c: { d: "x".repeat(120) } }, origin);
    const { text } = formatResolved(node);
    expect(JSON.parse(text)).toEqual(toJson(node));
    expect(text).toContain('  "b": [ 1, 2 ],\n');
    expect(text).toContain('  "c": {\n    "d": "xxx');
  });
  it("every node has a span with its origin", () => {
    const node = fromJson({ a: 1, b: [1, { z: null }], c: { d: "x".repeat(120) }, e: {} }, origin);
    const { text, spans } = formatResolved(node);
    expect(spans[0]).toMatchObject({ from: 0, to: text.length, path: [] });
    for (const s of spans) {
      const n = at(node, s.path);
      expect(JSON.parse(text.slice(s.from, s.to))).toEqual(toJson(n));
      expect(s.origin).toBe(n.origin);
    }
    expect(spans.length).toBe(9);
    for (let i = 1; i < spans.length; i++)
      expect(spans[i].from > spans[i - 1].from || (spans[i].from === spans[i - 1].from && spans[i].to <= spans[i - 1].to)).toBe(true);
  });
  it("key order is entry order", () => {
    const { text } = formatResolved(fromJson({ z: 1, a: 2 }, origin));
    expect(text).toBe('{ "z": 1, "a": 2 }');
  });
  it("strings are JSON-escaped", () => {
    const v = 'say "hi"\nnow';
    const { text } = formatResolved(fromJson({ s: v }, origin));
    expect(JSON.parse(text).s).toBe(v);
  });
});
