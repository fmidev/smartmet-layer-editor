import { describe, expect, it } from "vitest";
import { createScanner, SyntaxKind } from "jsonc-parser";
import { formatCompact, formatCompactMapped } from "../src/format/compact.js";
import { parseJsonDoc } from "../src/jsondoc/parse.js";

const countComments = (t: string) => {
  const sc = createScanner(t, false);
  let n = 0;
  for (let k = sc.scan(); k !== SyntaxKind.EOF; k = sc.scan())
    if (k === SyntaxKind.LineCommentTrivia || k === SyntaxKind.BlockCommentTrivia) n++;
  return n;
};
const keepsComments = (src: string, out: string) => expect(countComments(out)).toBe(countComments(src));
const same = (a: string, b: string) => expect(parseJsonDoc(b).value).toEqual(parseJsonDoc(a).value);

describe("formatCompact", () => {
  it("prints an isoband entry nested in an array on one line", () => {
    const src = '{"isobands":[{"qid":"t_0_5","lolimit":0,"hilimit":5,"attributes":{"class":"T_0_5"}}]}';
    const out = formatCompact(src);
    expect(out).toBe(
      '{\n  "isobands": [ { "qid": "t_0_5", "lolimit": 0, "hilimit": 5, "attributes": { "class": "T_0_5" } } ]\n}'
    );
    same(src, out);
  });

  it("prints a realistic isoband layer one setting per line", () => {
    const src = `{
  "layer_type": "isoband",
  "isobands": [
    {"qid": "t_0_5", "lolimit": 0, "hilimit": 5, "attributes": {"class": "T_0_5"}},
    {"qid": "t_5_10", "lolimit": 5, "hilimit": 10,
      "attributes": {"class": "T_5_10"}},
    {"qid": "t_10_15", "lolimit": 10.50, "hilimit": 15, "attributes": {"class": "T_10_15"}}
  ],
  "css": "layers/temperature.css",
  "attributes": {"shape-rendering": "crispEdges", "opacity": 1.0}
}`;
    const out = formatCompact(src);
    expect(out).toBe(`{
  "layer_type": "isoband",
  "isobands": [
    { "qid": "t_0_5", "lolimit": 0, "hilimit": 5, "attributes": { "class": "T_0_5" } },
    { "qid": "t_5_10", "lolimit": 5, "hilimit": 10, "attributes": { "class": "T_5_10" } },
    { "qid": "t_10_15", "lolimit": 10.50, "hilimit": 15, "attributes": { "class": "T_10_15" } }
  ],
  "css": "layers/temperature.css",
  "attributes": { "shape-rendering": "crispEdges", "opacity": 1.0 }
}`);
    same(src, out);
  });

  it("breaks a long object at width 100 but not at 200", () => {
    const src = JSON.stringify({ a: "x".repeat(30), b: "y".repeat(30), c: "z".repeat(30) });
    expect(src.length).toBeGreaterThan(100);
    const narrow = formatCompact(src);
    expect(narrow.split("\n").length).toBe(5);
    expect(formatCompact(src, { width: 200 }).split("\n").length).toBe(1);
    same(src, narrow);
  });

  it("keeps comments, making the container multi-line", () => {
    const src = '{ "a": 1, // first\n // own line\n "b": [1, 2] /* t */ }';
    const out = formatCompact(src);
    expect(out).toBe('{\n  "a": 1, // first\n  // own line\n  "b": [ 1, 2 ] /* t */\n}');
    same(src, out);
  });

  it("prints empty containers and comments before the closing bracket", () => {
    expect(formatCompact('{"a":{},"b":[ ]}')).toBe('{ "a": {}, "b": [] }');
    expect(formatCompact('[1,\n// end\n]')).toBe("[\n  1\n  // end\n]");
  });

  it("returns the input unchanged on a syntax error", () => {
    expect(formatCompact('{"a": ')).toBe('{"a": ');
  });

  it("keeps comments outside the root value", () => {
    for (const [src, exp] of [
      ['// head\n{"a":1}\n// tail\n', "// head\n{ \"a\": 1 }\n// tail"],
      ['{"a":1} // t', '{ "a": 1 } // t'],
      ["// only\n5", "// only\n5"],
    ]) {
      const out = formatCompact(src);
      expect(out).toBe(exp);
      keepsComments(src, out);
    }
  });

  it("keeps the comment count for key-value, block and nested comments", () => {
    for (const src of [
      '{ "a": /* kv */ 1, "b": { // n\n "c": [ /* x */ 1, // y\n 2 ] } }',
      '/* h */ [1, /* m */ 2] /* t */ // u',
    ]) {
      const out = formatCompact(src);
      keepsComments(src, out);
      same(src, out);
    }
  });
});

describe("formatCompactMapped", () => {
  it("sourceLines maps display lines to source lines", () => {
    const r = formatCompactMapped('{\n  "a": 1,\n  // note\n  "b": [\n    1,\n    2\n  ]\n}\n');
    expect(r.text).toBe('{\n  "a": 1,\n  // note\n  "b": [ 1, 2 ]\n}');
    expect(r.sourceLines).toEqual([1, 2, 3, 4, 8]);
  });
  it("unparseable text maps to itself", () => {
    const r = formatCompactMapped('{\n  "a": \n');
    expect(r.text).toBe('{\n  "a": \n');
    expect(r.sourceLines).toEqual([1, 2, 3]);
  });
  it("CRLF source lines are counted once", () => {
    const r = formatCompactMapped('// c\r\n{\r\n  "a": 1,\r\n  "b": {\r\n // x\r\n"c": 2 }\r\n}\r\n', { width: 5 });
    expect(r.sourceLines.length).toBe(r.text.split("\n").length);
    expect(r.sourceLines[0]).toBe(1);
    expect(r.sourceLines[1]).toBe(2);
    expect(r.sourceLines.at(-1)).toBe(7);
  });
});
