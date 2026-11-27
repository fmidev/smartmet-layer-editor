import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { buildPressSchema, pressReferencePath } from "../scripts/gen-press-schema.js";
import { fromJson, type RObject } from "../src/resolve/rnode.js";
import { checkLayerSettings, layerSchema, settingDoc, structAt } from "../src/schema/schema.js";
import type { JsonValue } from "../src/types.js";

const layer = (v: object): RObject => fromJson(v as JsonValue, { file: "/p.json", path: [] }) as RObject;
const codes = (v: object) => checkLayerSettings(layer(v)).map((i) => [i.code, (i.path ?? []).join(".")]);

describe("press schema", () => {
  it("knows the press layers and their structures", () => {
    expect(Object.keys(layerSchema("table")!.settings)).toContain("locations");
    expect(structAt("table", ["times"])?.name).toBe("Press table times");
    expect(structAt("table", ["cells", 0, "aggregate"])?.name).toBe("Press aggregate");
    expect(structAt("table", ["cells", 0, "classes", 1])?.name).toBe("Press table classes");
    expect(settingDoc("timetext", "hour_tz")?.doc).toMatch(/zone/);
    expect(settingDoc("image", "condition")?.type).toBe("Press condition");
    expect(layerSchema("tag")!.settings.tags?.type).toBe("[Press tags entry]");
    expect(layerSchema("tag")!.settings.cdata).toBeDefined(); // the WMS settings of tag stay
    expect(structAt("table", ["cells", 0, "texts", 2])?.name).toBe("Press table texts");
    expect(structAt("pointgrid", ["locations", 3, "place"])?.name).toBe("Press pointgrid place");
    expect(structAt("pointgrid", ["cells", 0, "aggregate"])?.name).toBe("Press aggregate");
    expect(structAt("centres", ["low"])?.name).toBe("Press centres high");
    expect(structAt("chart", ["series", 1, "aggregate"])?.name).toBe("Press aggregate");
    expect(structAt("chart", ["period"])?.name).toBe("Press chart period");
    expect(structAt("pointgrid", ["cells", 0, "rotate"])?.name).toBe("Press table rotate");
    expect(structAt("extreme", ["classes", 0])?.name).toBe("Press table classes");
  });
  it("flags unknown settings of press layers and their strict structures", () => {
    expect(codes({ layer_type: "timetext", kind: "valid", hourz: 1 })).toEqual([["schema-unknown-setting", "hourz"]]);
    expect(codes({ layer_type: "table", locations: [], times: { days: [0] }, geometry: { row_height: 1, column_width: 1 },
      cells: [{ parameter: "T", classes: [{ lolimit: 0, colour: "x" }] }] })).toEqual([["schema-unknown-setting", "cells.0.classes.0.colour"]]);
    expect(codes({ layer_type: "image", symbol: "a", condition: { weekdays: [1], when: 1 } })).toEqual([["schema-unknown-setting", "condition.when"]]);
    // a qdpress missing value (32700) is not a coordinate
    expect(codes({ layer_type: "table", locations: [{ name: "A", latitude: 32700, longitude: 21.4 }] })).toEqual([["schema-value", "locations.0.latitude"]]);
    expect(codes({ layer_type: "pointgrid", locations: [{ name: "A", latitude: 60, longitude: 32700, place: { x: 0, y: 0 } }] })).toEqual([["schema-value", "locations.0.longitude"]]);
    // a chart location is a table location plus the observation station; fmisid is chart only
    expect(codes({ layer_type: "chart", location: { name: "A", latitude: 62.4, longitude: 32700, fmisid: 101339 } })).toEqual([["schema-value", "location.longitude"]]);
    expect(codes({ layer_type: "table", locations: [{ name: "A", latitude: 60, longitude: 25, fmisid: 1 }] })).toEqual([["schema-unknown-setting", "locations.0.fmisid"]]);
    // `from.day` rows: the keys of the object form of `from`
    expect(codes({ layer_type: "chart", period: { from: { month_start: true, months: -11 }, to: { day: 0 } } })).toEqual([]);
    expect(codes({ layer_type: "chart", period: { from: "month_start", to: { weeks: 1 } } })).toEqual([["schema-unknown-setting", "period.to.weeks"]]);
  });
  it("knows the repeat layer: its times entries, grid and copies", () => {
    expect(Object.keys(layerSchema("repeat")!.settings)).toEqual(expect.arrayContaining(["qid", "layers", "times", "count", "grid", "copies", "x", "y"]));
    expect(structAt("repeat", ["grid"])?.name).toBe("Press repeat grid");
    expect(structAt("repeat", ["copies", 1])?.name).toBe("Press repeat copies");
    expect(structAt("repeat", ["times", 0])?.name).toBe("Press repeat times");
    expect(structAt("repeat", ["times", 0, "from"])?.name).toBe("Press repeat from");
    expect(codes({ layer_type: "repeat", qid: "r", layers: [], count: 2, grid: { columns: 2, dx: 1, dy: 2, gap: 1 } })).toEqual([["schema-unknown-setting", "grid.gap"]]);
    expect(codes({ layer_type: "repeat", qid: "r", layers: [], copies: [{ x: 1, set: { "a.b": 1 } }],
      times: [{ from: { day: 1, hour: 14, localtime: "utc" }, every: 8, count: 4 }, { days: [2, 3], hour: 12 }, { day: 5, hour_tz: "UTC" }] })).toEqual([]);
  });
});

describe("press schema generator", () => {
  it("a row `a.b` is a key of the object a", () => {
    const md = "## 15. Layer `chart`\n\n| Key | Type | Default | Meaning |\n|---|---|---|---|\n| `when` | string or object | - | A time. |\n| `when.day` | int | `0` | Days. |\n";
    const out = buildPressSchema(md);
    expect(out.layers.chart!.settings.when!.type).toBe("string or Press chart when");
    expect(out.types["Press chart when"]!.settings.day!.type).toBe("int");
    expect(out.layers.chart!.settings["when.day"]).toBeUndefined();
  });
  it("a key both in prose and in a table keeps the prose first and both forms", () => {
    const md = "## 4. Layer `table`\n\n### 4.8 `cells[]`\n\n| Key | Type | Default | Validation |\n|---|---|---|---|\n| `format` | string | none | Time format tokens. |\n";
    const f = buildPressSchema(md).types["Press table cells"]!.settings.format!;
    expect(f.type).toBe("Press number format or string");
    expect(f.doc).toMatch(/^Number format of a number cell.* In a time cell: Time format tokens\.$/);
  });
});

describe("press schema is up to date", () => {
  const ref = pressReferencePath();
  const present = fs.existsSync(ref);
  it.skipIf(!present)("press.json matches docs/press-layers.md", () => {
    const sortKeys = (v: unknown): unknown => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;
    const text = JSON.stringify(sortKeys(buildPressSchema(fs.readFileSync(ref, "utf8"))), null, 2) + "\n";
    expect(fs.readFileSync(new URL("../src/schema/press.json", import.meta.url), "utf8")).toBe(text);
  });
});
