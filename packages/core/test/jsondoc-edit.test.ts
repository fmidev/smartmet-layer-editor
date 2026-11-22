import { describe, expect, it } from "vitest";
import { applyJsonEdits } from "../src/jsondoc/edit.js";

function ok(r: ReturnType<typeof applyJsonEdits>) {
  if (!r.ok) throw new Error(r.reason);
  return r;
}

describe("applyJsonEdits", () => {
  it("a file with a leading BOM round-trips and keeps the BOM", () => {
    const t = '\uFEFF{"a": 1, "b": 2}';
    const r = ok(applyJsonEdits(t, [{ op: "set", path: ["b"], value: 3 }]));
    expect(r.text).toBe('\uFEFF{"a": 1, "b": 3}');
    expect(ok(applyJsonEdits(t, [{ op: "set", path: ["a"], value: 1 }])).text).toBe(t);
  });
  it("set to identical value changes nothing", () => {
    const t = '{"a": 1, "b": [1, 2]}';
    const r = ok(applyJsonEdits(t, [{ op: "set", path: ["a"], value: 1 }]));
    expect(r.changed).toBe(false);
    expect(r.text).toBe(t);
  });
  it("set scalar touches only that token", () => {
    const t = '{\n  "a": 1, // keep\n  "b": 2\n}\n';
    const r = ok(applyJsonEdits(t, [{ op: "set", path: ["a"], value: 5 }]));
    expect(r.changed).toBe(true);
    expect(r.text).toBe('{\n  "a": 5, // keep\n  "b": 2\n}\n');
  });
  it("new object value uses repo style", () => {
    const t = '{\n  "a": 1\n}\n';
    const r = ok(applyJsonEdits(t, [{ op: "set", path: ["c"], value: { x: 1, y: [1, 2] } }]));
    expect(r.text).toBe('{\n  "a": 1,\n  "c": {\n    "x": 1,\n    "y": [\n      1,\n      2\n    ]\n  }\n}\n');
  });
  it("set creates missing parent objects", () => {
    const r = ok(applyJsonEdits("{}", [{ op: "set", path: ["a", "b"], value: 1 }]));
    expect(JSON.parse(r.text)).toEqual({ a: { b: 1 } });
  });
  it("tab-indented file: untouched lines keep tabs", () => {
    const t = '{\n\t"a": 1,\n\t"b": {\n\t\t"c": 2\n\t},\n\t"d": 3\n}\n';
    const r = ok(applyJsonEdits(t, [{ op: "set", path: ["b", "c"], value: 9 }]));
    const a = t.split("\n"), b = r.text.split("\n");
    expect(b.length).toBe(a.length);
    const diff = a.map((l, i) => i).filter((i) => a[i] !== b[i]);
    expect(diff).toEqual([3]);
    expect(b[3]).toBe("\t\t\"c\": 9");
  });
  it("insert into array", () => {
    const t = '{\n  "l": [\n    0,\n    2\n  ]\n}\n';
    const r = ok(applyJsonEdits(t, [{ op: "insert", path: ["l"], index: 1, value: 1 }]));
    expect(r.text).toBe('{\n  "l": [\n    0,\n    1,\n    2\n  ]\n}\n');
  });
  it("insert object keeps other lines intact (tabs)", () => {
    const t = '{\n\t"l": [\n\t\t{"a": 1}\n\t]\n}\n';
    const r = ok(applyJsonEdits(t, [{ op: "insert", path: ["l"], index: 1, value: { b: 2 } }]));
    expect(JSON.parse(r.text)).toEqual({ l: [{ a: 1 }, { b: 2 }] });
    expect(r.text.startsWith('{\n\t"l": [\n\t\t{"a": 1},')).toBe(true);
    expect(r.text.endsWith("\n\t]\n}\n")).toBe(true);
  });
  it("remove band object handles commas and leaves other lines", () => {
    const t = '{\n  "l": [\n    {"a": 1},\n    {"b": 2},\n    {"c": 3}\n  ]\n}\n';
    const mid = ok(applyJsonEdits(t, [{ op: "remove", path: ["l", 1] }]));
    expect(mid.text).toBe('{\n  "l": [\n    {"a": 1},\n    {"c": 3}\n  ]\n}\n');
    const last = ok(applyJsonEdits(t, [{ op: "remove", path: ["l", 2] }]));
    expect(last.text).toBe('{\n  "l": [\n    {"a": 1},\n    {"b": 2}\n  ]\n}\n');
    const first = ok(applyJsonEdits(t, [{ op: "remove", path: ["l", 0] }]));
    expect(first.text).toBe('{\n  "l": [\n    {"b": 2},\n    {"c": 3}\n  ]\n}\n');
  });
  it("remove from one-line object does not reformat", () => {
    const r = ok(applyJsonEdits('{"a": 1, "b": 2, "c": 3}', [{ op: "remove", path: ["b"] }]));
    expect(r.text).toBe('{"a": 1, "c": 3}');
  });
  it("refuses on syntax error", () => {
    const r = applyJsonEdits('{"a": ', [{ op: "set", path: ["a"], value: 1 }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.startsWith("syntax error in file")).toBe(true);
  });
  it("refuses remove of missing path", () => {
    const r = applyJsonEdits('{"a": 1}', [{ op: "remove", path: ["z"] }]);
    expect(!r.ok && r.reason.startsWith("path not found")).toBe(true);
  });
  it("refuses insert into non-array", () => {
    const r = applyJsonEdits('{"a": 1}', [{ op: "insert", path: ["a"], index: 0, value: 1 }]);
    expect(!r.ok && r.reason.startsWith("not an array")).toBe(true);
  });
  it("refuses insert beyond length", () => {
    const r = applyJsonEdits('{"a": [1]}', [{ op: "insert", path: ["a"], index: 2, value: 1 }]);
    expect(!r.ok && r.reason.startsWith("index out of range")).toBe(true);
  });
  it("multiple edits apply in order", () => {
    const t = '{\n  "a": 1,\n  "b": 2\n}\n';
    const e1 = { op: "set" as const, path: ["a"], value: 7 };
    const e2 = { op: "set" as const, path: ["b"], value: [1] };
    const both = ok(applyJsonEdits(t, [e1, e2]));
    const seq = ok(applyJsonEdits(ok(applyJsonEdits(t, [e1])).text, [e2]));
    expect(both.text).toBe(seq.text);
  });
});

describe("applyJsonEdits minimality", () => {
  it("insert into empty array and at end", () => {
    const a = ok(applyJsonEdits('{\n  "l": []\n}\n', [{ op: "insert", path: ["l"], index: 0, value: 1 }]));
    expect(a.text).toBe('{\n  "l": [\n    1\n  ]\n}\n');
    const b = ok(applyJsonEdits('{"l": [1, 2]}', [{ op: "insert", path: ["l"], index: 2, value: 3 }]));
    expect(b.text).toBe('{"l": [1, 2, 3]}');
  });
  it("set new key in tab file leaves other lines alone", () => {
    const t = '{\n\t"a": {\n\t\t"x": 1\n\t},\n\t"b": 2\n}\n';
    const r = ok(applyJsonEdits(t, [{ op: "set", path: ["a", "y"], value: { z: 1 } }]));
    expect(r.text).toBe('{\n\t"a": {\n\t\t"x": 1,\n\t\t"y": {\n\t\t\t"z": 1\n\t\t}\n\t},\n\t"b": 2\n}\n');
  });
  it("set new key in one-line object keeps rest", () => {
    const r = ok(applyJsonEdits('{"a": 1, "b": [1, 2]}', [{ op: "set", path: ["c"], value: 3 }]));
    expect(r.text.startsWith('{"a": 1, "b": [1, 2],')).toBe(true);
  });
  it("replace array element in place", () => {
    const t = '{\n\t"l": [\n\t\t1,\n\t\t2\n\t]\n}\n';
    expect(ok(applyJsonEdits(t, [{ op: "set", path: ["l", 1], value: 5 }])).text).toBe(t.replace("2", "5"));
  });
});

const rm = (t: string, path: (string | number)[]) => applyJsonEdits(t, [{ op: "remove", path }]);
const txt = (r: ReturnType<typeof applyJsonEdits>) => ok(r).text;
const reason = (r: ReturnType<typeof applyJsonEdits>) => (r.ok ? "OK" : r.reason);

describe("fix round 1", () => {
  it("remove sole element on line 1", () => {
    expect(txt(rm('{"l": [1], "b": 2}', ["l", 0]))).toBe('{"l": [], "b": 2}');
    expect(txt(rm('{"a": 1}', ["a"]))).toBe("{}");
    expect(txt(rm("[1]", [0]))).toBe("[]");
    expect(txt(rm('{"a": {"x": 1}, "b": 2}', ["a", "x"]))).toBe('{"a": {}, "b": 2}');
  });
  it("comments next to commas", () => {
    expect(txt(rm('{"l": [1 /*c*/, 2, 3]}', ["l", 0]))).toBe('{"l": [2, 3]}');
    const t = '{\n  "a": 1 /* note */,\n  "b": 2\n}\n';
    expect(txt(rm(t, ["a"]))).toBe('{\n  "b": 2\n}\n');
    const t2 = '{\n  "a": 1 /* n */,\n  "b": 2\n}\n';
    expect(txt(rm(t2, ["b"]))).toBe('{\n  "a": 1 /* n */\n}\n');
  });
  it("duplicate keys refuse", () => {
    const t = '{"a": 1, "a": 2}';
    expect(reason(applyJsonEdits(t, [{ op: "set", path: ["a"], value: 3 }]))).toMatch(/^duplicate key/);
    expect(reason(rm(t, ["a"]))).toMatch(/^duplicate key/);
  });
  it("former modify fallbacks are refusals", () => {
    expect(reason(applyJsonEdits('{"a":1}', [{ op: "set", path: ["a", "x"], value: 1 }]))).toMatch(/^path not found/);
    expect(reason(applyJsonEdits('{"l": [1], "b": 2}', [{ op: "set", path: ["l", 5], value: 1 }]))).toMatch(/^index out of range/);
  });
  it("trailing-comma file", () => {
    const t = '{\n  "l": [\n    1,\n    2,\n  ]\n}\n';
    expect(txt(applyJsonEdits(t, [{ op: "insert", path: ["l"], index: 2, value: 3 }]))).toBe('{\n  "l": [\n    1,\n    2,\n    3\n  ]\n}\n');
    expect(txt(rm(t, ["l", 1]))).toBe('{\n  "l": [\n    1,\n  ]\n}\n');
  });
  it("empty containers keep comments", () => {
    const t = '{\n  "l": [\n    // none yet\n  ]\n}\n';
    const r = txt(applyJsonEdits(t, [{ op: "insert", path: ["l"], index: 0, value: 1 }]));
    expect(r).toContain("// none yet");
    expect(JSON.parse(r.replace("// none yet", ""))).toEqual({ l: [1] });
    const o = txt(applyJsonEdits("{ /* later */ }", [{ op: "set", path: ["a", "b"], value: 1 }]));
    expect(o).toContain("/* later */");
    expect(JSON.parse(o.replace("/* later */", ""))).toEqual({ a: { b: 1 } });
  });
  it("append after trailing line comment", () => {
    const t = '{\n  "a": 1 // c\n}\n';
    expect(txt(applyJsonEdits(t, [{ op: "set", path: ["b"], value: 2 }]))).toBe('{\n  "a": 1, // c\n  "b": 2\n}\n');
  });
  it("remove last item keeps previous comment", () => {
    const t = '[\n    1, // one\n    2 // two\n]';
    expect(txt(rm(t, [1]))).toBe("[\n    1 // one\n]");
  });
  it("remove middle own-line item with trailing comment", () => {
    const t = '[\n    1,\n    2, // two\n    3\n]';
    expect(txt(rm(t, [1]))).toBe("[\n    1,\n    3\n]");
  });
  it("CRLF file uses CRLF for inserted text", () => {
    const t = '{\r\n  "a": 1\r\n}\r\n';
    expect(txt(applyJsonEdits(t, [{ op: "set", path: ["c"], value: { x: 1 } }]))).toBe('{\r\n  "a": 1,\r\n  "c": {\r\n    "x": 1\r\n  }\r\n}\r\n');
    expect(txt(rm('[\r\n  1,\r\n  2\r\n]', [1]))).toBe("[\r\n  1\r\n]");
  });
  it("never throws", () => {
    expect(reason(applyJsonEdits("[1]", [{ op: "set", path: ["a"], value: 1 }]))).toMatch(/^path not found/);
  });
});

describe("indentation of inserted values", () => {
  it("follows the file's own indent step", () => {
    const text = `{\n "a": [\n  1\n ]\n}\n`;
    const r = applyJsonEdits(text, [{ op: "insert", path: ["a"], index: 1, value: { b: [1] } }]);
    expect(r.ok && r.text).toBe(`{\n "a": [\n  1,\n  {\n   "b": [\n    1\n   ]\n  }\n ]\n}\n`);
  });
  it("uses tabs in a tab-indented file", () => {
    const text = `{\n\t"a": {}\n}\n`;
    const r = applyJsonEdits(text, [{ op: "set", path: ["a", "x"], value: { y: 1 } }]);
    expect(r.ok && r.text).toBe(`{\n\t"a": {\n\t\t"x": {\n\t\t\t"y": 1\n\t\t}\n\t}\n}\n`);
  });
});
