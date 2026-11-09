import { describe, expect, it } from "vitest";
import { applyJsonEdits } from "../src/jsondoc/edit.js";
import { diffJson, editsFromCompact } from "../src/jsondoc/diff.js";
import { formatCompact } from "../src/format/compact.js";
import { parseJsonDoc } from "../src/jsondoc/parse.js";

describe("diffJson", () => {
  it("equal → no edits", () => expect(diffJson({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([]));
  it("changed scalar → one set at its path", () =>
    expect(diffJson({ a: { b: 1 }, c: 1 }, { a: { b: 2 }, c: 1 })).toEqual([{ op: "set", path: ["a", "b"], value: 2 }]));
  it("added key → set; removed key → remove", () => {
    expect(diffJson({ a: 1 }, { a: 1, b: 2 })).toEqual([{ op: "set", path: ["b"], value: 2 }]);
    expect(diffJson({ a: 1, b: 2 }, { a: 1 })).toEqual([{ op: "remove", path: ["b"] }]);
  });
  it("array insert in middle → one insert at index", () =>
    expect(diffJson({ x: [1, 2, 4] }, { x: [1, 2, 3, 4] })).toEqual([{ op: "insert", path: ["x"], index: 2, value: 3 }]));
  it("array delete → one remove", () =>
    expect(diffJson([1, 2, 3], [1, 3])).toEqual([{ op: "remove", path: [1] }]));
  it("type change → set whole value", () => {
    expect(diffJson({ a: [1] }, { a: { b: 1 } })).toEqual([{ op: "set", path: ["a"], value: { b: 1 } }]);
    expect(diffJson({ a: null }, { a: 1 })).toEqual([{ op: "set", path: ["a"], value: 1 }]);
  });
  it("multiple removes and inserts apply sequentially", () => {
    const b = [1, 2, 3, 4, 5, 6];
    const a = [0, 2, 9, 4, 7, 8, 6];
    const r = applyJsonEdits(JSON.stringify(b), diffJson(b, a));
    expect(r.ok && JSON.parse(r.text)).toEqual(a);
  });
});

const file = `{
  // product comment
  "title": "T", /* block */
  "layers": [
    { "qid": "a", "n": 1 },
    { "qid": "b", "n": 2 },
    { "qid": "c", "n": 3 }
  ],
  "opts": { "x": 1, "y": [1, 2, 3] }
}
`;
const variants: Record<string, string> = {
  lf: file,
  crlf: file.replace(/\n/g, "\r\n"),
  tab: file.replace(/^( {2})+/gm, (m) => "\t".repeat(m.length / 2)),
};
const edits: Array<(v: any) => void> = [
  (v) => { v.title = "U"; },
  (v) => { v.layers.splice(1, 0, { qid: "z", n: 9 }); },
  (v) => { v.layers.splice(0, 1); },
  (v) => { v.opts.z = true; delete v.opts.x; },
  (v) => { v.layers[2].n = 30; v.opts.y.push(4); },
  (v) => { v.layers.reverse(); },
];

describe("editsFromCompact round trip", () => {
  for (const [name, text] of Object.entries(variants))
    edits.forEach((mut, k) =>
      it(`${name} edit ${k}`, () => {
        const compact = formatCompact(text);
        const want = parseJsonDoc(compact).value as any;
        mut(want);
        const edited = JSON.stringify(want, null, 2).replace("{", `{\n// product comment\n/* block */`);
        const res = editsFromCompact(text, edited);
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        const out = applyJsonEdits(text, res.edits);
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        expect(parseJsonDoc(out.text).value).toEqual(want);
        if (k === 0) expect(out.text).toBe(text.replace('"T"', '"U"'));
        expect(out.text.endsWith(text.endsWith("\r\n") ? "}\r\n" : "}\n")).toBe(true);
        // untouched head and tail bytes survive
        expect(out.text.startsWith(text.slice(0, text.indexOf('"title"')))).toBe(true);
      }),
    );
  it("comment change refused", () => {
    const r = editsFromCompact(file, '{ "title": "T" }');
    expect(r).toEqual({ ok: false, reason: "Comments can only be changed in the file itself" });
  });
  it("syntax error refused with line", () => {
    const r = editsFromCompact(file, '{\n"a": 1,\n"b": }');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/line 3/);
  });
});

describe("editsFromCompact comments inside edited elements", () => {
  const f = '{\n  "layers": [\n    { "qid": "a", /* keep */ "n": 1 },\n    { "qid": "b", "n": 2 }\n  ],\n  "tail": 1\n}\n';
  it("modified element + insert at 0 keeps the inner comment", () => {
    const text = '{ "layers": [ {"qid":"new"}, { "qid": "a", /* keep */ "n": 5 }, { "qid": "b", "n": 2 } ], "tail": 1 }';
    const r = editsFromCompact(f, text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = applyJsonEdits(f, r.edits);
    expect(out.ok && out.text).toContain('{ "qid": "a", /* keep */ "n": 5 }');
    expect(out.ok && out.text.endsWith('    { "qid": "b", "n": 2 }\n  ],\n  "tail": 1\n}\n')).toBe(true);
    expect(out.ok && parseJsonDoc(out.text).value).toEqual(parseJsonDoc(text).value);
  });
  it("backstop refuses a replacement that drops a comment", () => {
    const text = '{ /* keep */ "layers": [ 7, { "qid": "b", "n": 2 } ], "tail": 1 }';
    const g = '{\n  /* keep */ "layers": [ { "qid": "a" }, { "qid": "b", "n": 2 } ],\n  "tail": 1\n}\n';
    const h = g.replace('{ "qid": "a" }', '{ "qid": "a", /* in */ "x": 1 }');
    const r = editsFromCompact(h, text.replace("7", '/* in */ 7'));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/remove comments inside an edited element/);
  });
  it("edited text from formatCompact with an inline comment", () => {
    const edited = formatCompact(f).replace('"n": 1', '"n": 9');
    const r = editsFromCompact(f, edited);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = applyJsonEdits(f, r.edits);
    expect(out.ok && out.text).toBe(f.replace('"n": 1', '"n": 9'));
  });
});
