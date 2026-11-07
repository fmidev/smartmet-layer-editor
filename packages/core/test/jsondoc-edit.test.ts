import { describe, expect, it } from "vitest";
import { applyJsonEdits } from "../src/jsondoc/edit.js";

function ok(r: ReturnType<typeof applyJsonEdits>) {
  if (!r.ok) throw new Error(r.reason);
  return r;
}

describe("applyJsonEdits", () => {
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
