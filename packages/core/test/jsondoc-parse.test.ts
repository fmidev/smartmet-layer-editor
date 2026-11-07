import { describe, expect, it } from "vitest";
import { locatePath, offsetToLine, parseJsonDoc } from "../src/jsondoc/parse.js";

describe("parseJsonDoc", () => {
  it("parses line and block comments", () => {
    const d = parseJsonDoc('{ "a": 1, // c\n "b": /* x */ 2 }');
    expect(d.value).toEqual({ a: 1, b: 2 });
    expect(d.issues).toEqual([]);
  });

  it("a leading BOM is accepted", () => {
    const text = '\uFEFF{"a":1}';
    const d = parseJsonDoc(text);
    expect(d.value).toEqual({ a: 1 });
    expect(d.issues).toEqual([]);
    expect(d.tree?.offset).toBe(1);
    expect(locatePath(d, ["a"])).toMatchObject({ offset: 6, length: 1 });
    expect(text.slice(6, 7)).toBe("1");
  });

  it("accepts tabs", () => {
    const d = parseJsonDoc('{\n\t"a": {\n\t\t"b": 1\n\t}\n}');
    expect(d.value).toEqual({ a: { b: 1 } });
    expect(d.issues).toEqual([]);
  });

  it("trailing comma is accepted with a warning", () => {
    const d = parseJsonDoc('{"a":[1,2,],}');
    expect(d.value).toEqual({ a: [1, 2] });
    const w = d.issues.filter((i) => i.code === "trailing-comma");
    expect(d.issues).toHaveLength(1);
    expect(w[0].severity).toBe("warning");
    expect(w[0].path).toBeUndefined();
    expect(w[0].message).toContain("line 1");
  });

  it("syntax error is an error issue", () => {
    const d = parseJsonDoc('{"a": }', "x.json");
    expect(d.value).toBeUndefined();
    expect(d.issues[0].code).toBe("json-syntax");
    expect(d.issues[0].severity).toBe("error");
    expect(d.issues[0].file).toBe("x.json");
    expect(d.issues[0].message).toContain("line 1");
  });

  it("duplicate keys: last wins", () => {
    expect(parseJsonDoc('{"a":1,"a":2}').value).toEqual({ a: 2 });
  });

  it("real-world comment file", () => {
    const text = `{
  "priority": [
    96, // 10: WaWa 96 - Thunderstorm, heavy, with hail
    95, // 10: WaWa 95 - Thunderstorm, heavy, with rain showers and/or snow showers
    73, // 10: WaWa 73 - Snow, heavy
    68, // 10: WaWa 68 - Rain, (or drizzle) and snow, moderate or heavy
    66 // 10: WaWa 66 - Rain, freezing, heavy
  ]
}`;
    const d = parseJsonDoc(text);
    expect(d.issues).toEqual([]);
    expect(d.value).toEqual({ priority: [96, 95, 73, 68, 66] });
  });

  it("offsetToLine is 1-based", () => {
    expect(offsetToLine("a\nb\nc", 0)).toBe(1);
    expect(offsetToLine("a\nb\nc", 2)).toBe(2);
    expect(offsetToLine("a\nb\nc", 4)).toBe(3);
  });
});
