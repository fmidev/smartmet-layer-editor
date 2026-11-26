import { describe, expect, it } from "vitest";
import { enumValues, fieldKind, panelSettings, structSettings } from "../src/press/fields.js";
import { settingDoc } from "../src/schema/schema.js";

describe("press fields", () => {
  it("reads choices before 'else throws'", () => {
    expect(enumValues('`"rgb"` or `"cmyk"`, else throws')).toEqual(["rgb", "cmyk"]);
    expect(enumValues("`valid`, `now`, `origintime`, `sunrise`, `sunset`, else throws.")).toEqual(["valid", "now", "origintime", "sunrise", "sunset"]);
    expect(enumValues("0-23, else throws")).toBeUndefined();
  });
  it("maps documented types to fields", () => {
    expect(fieldKind(settingDoc("timetext", "kind")!)).toEqual({ kind: "enum", values: ["valid", "now", "origintime", "sunrise", "sunset"] });
    expect(fieldKind(settingDoc("timetext", "hour")!)).toEqual({ kind: "number", integer: true });
    expect(fieldKind(settingDoc("image", "x")!)).toEqual({ kind: "number", integer: false });
    expect(fieldKind(settingDoc("table", "times")!)).toEqual({ kind: "struct", struct: "Press table times" });
    expect(fieldKind(settingDoc("table", "locations")!)).toEqual({ kind: "json" });
    expect(fieldKind(settingDoc("textblock", "text")!)).toEqual({ kind: "json" });
    expect(fieldKind({ name: "b", type: "bool", doc: "" })).toEqual({ kind: "bool" });
    expect(fieldKind(settingDoc(undefined, "language")!)).toEqual({ kind: "string" });
  });
  it("lists a layer's panel settings with the condition last", () => {
    const names = panelSettings("timetext").map((d) => d.name);
    expect(names).toContain("format");
    expect(names.at(-1)).toBe("condition");
    // every layer can have a stylesheet: a table does not document css itself; a weathermap does, once
    expect(panelSettings("table").map((d) => d.name).slice(-2)).toEqual(["css", "condition"]);
    expect(panelSettings("weathermap").filter((d) => d.name === "css")).toHaveLength(1);
    expect(structSettings("Press page").map((d) => d.name)).toEqual(expect.arrayContaining(["width", "unit", "bleed"]));
  });
});
