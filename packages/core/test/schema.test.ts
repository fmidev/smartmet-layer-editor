import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { buildSchema, referencePath, serializeSchema } from "../scripts/gen-schema.js";
import layersJson from "../src/schema/layers.json" with { type: "json" };
import { fromJson, type RObject } from "../src/resolve/rnode.js";
import { checkLayerSettings, checkProductSettings, commonSettings, layerSchema, layerSettings, layerTypes, settingDoc, structAt, structSchema, typeForms } from "../src/schema/schema.js";
import type { JsonValue } from "../src/types.js";

const layer = (v: object): RObject => fromJson(v as JsonValue, { file: "/p.json", path: [] }) as RObject;

describe("generator", () => {
  it("parses HTML rows (also with a trailing |), markdown rows and the layer_type table", () => {
    const md = [
      "### Layers",
      "<table>",
      "<tr><td>qid</td><td>(string)</td><td>-</td><td colspan=\"2\">An <b>id</b> &lt;x&gt;.</td></tr>",
      "<tr><td>arrow</td><td>ArrowLayer</td></tr>",
      "</table>",
      "#### FooBarLayer",
      "<pre><b>FooBarLayer</b></pre>",
      "| Name | Type | Default value | Description |",
      "| ---- | ---- | ------------- | ----------- |",
      "| alpha | (int) | 3 | The a \\| b. |",
      "| not a name | x | y | z |",
      "<tr><td>beta</td><td>(string)</td><td>-</td><td>Pattern \"x\"|",
      "##### Sub",
      "| gamma | _Thing_ | | Sub setting. |",
      "#### IsolabelLayer",
      "| delta | bool | | d |",
      "| `epsilon` | string | `a, b` | Written as code. |",
      "| `C` | Not a settings row |",
    ].join("\n");
    const s = buildSchema(md);
    expect(s.common.qid).toEqual({ name: "qid", type: "(string)", default: "-", doc: "An id <x>." });
    expect(Object.keys(s.layers)).toEqual(["foobar", "isolabel"]);
    const f = s.layers.foobar.settings;
    expect(f.alpha).toEqual({ name: "alpha", type: "(int)", default: "3", doc: "The a | b." });
    expect(f.beta.doc).toBe('Pattern "x"');
    expect(f.gamma).toEqual({ name: "gamma", type: "Thing", doc: "Sub setting." });
    expect(Object.keys(f)).toEqual(["alpha", "beta", "gamma"]);
    expect(s.layers.isolabel.settings.epsilon).toEqual({ name: "epsilon", type: "string", default: "a, b", doc: "Written as code." });
    expect(Object.keys(s.layers.isolabel.settings)).toEqual(["delta", "epsilon"]);
  });
});

describe("generator: structures", () => {
  it("reads the Structure definitions section, its titled tables and the sub-tables of layer sections", () => {
    const md = [
      "<tr><td>loc</td><td>LocLayer</td></tr>",
      "#### LocLayer",
      "<pre><b>LocLayer</b></pre>",
      "| keyword | string | - | Own setting. |",
      "<pre><b>Allowed priority values</b></pre>",
      "| symbol_x | string | - | Still the layer's. |",
      "<pre><b>LabelConfig — common settings</b></pre>",
      "| algorithm | string | none | Sub-table setting. |",
      "<pre><b>LocLayer</b></pre>",
      "| symbol_y | string | - | Back to the layer. |",
      "### Structure definitions",
      "#### Smoother structure",
      "<pre><b>Smoother</b></pre>",
      "| size | int | - | Points. |",
      "#### Isofilter structure",
      "| type | string | none | Type. |",
      "<pre><b>Isofilter validate</b></pre>",
      "| tries | int | 4 | Tries. |",
      "### Sampling structure",
      "| resolution | double | - | km. |",
      "### Introduction",
      "| after | int | - | Not a structure. |",
    ].join("\n");
    const s = buildSchema(md);
    expect(Object.keys(s.layers.loc.settings)).toEqual(["keyword", "symbol_x", "symbol_y"]);
    expect(Object.keys(s.types).sort()).toEqual(["Isofilter", "Isofilter validate", "LabelConfig", "Sampling", "Smoother"]);
    expect(Object.keys(s.types.LabelConfig.settings)).toEqual(["algorithm"]);
    expect(Object.keys(s.types["Isofilter validate"].settings)).toEqual(["tries"]);
  });
});

describe("structures", () => {
  it("resolves type strings to their object and array forms", () => {
    expect(typeForms("Smoother")).toEqual({ object: "Smoother" });
    expect(typeForms("_Isofilter_")).toEqual({ object: "Isofilter" });
    expect(typeForms("[Isoband]")).toEqual({ array: "Isoband" });
    expect(typeForms("[Intersect]_ or _Intersect")).toEqual({ object: "Intersection", array: "Intersection" });
    expect(typeForms("[LabelConfig](#labelconfig-settings)")).toEqual({ object: "LabelConfig" });
    expect(typeForms("(string)")).toEqual({});
    expect(typeForms(undefined)).toEqual({});
  });

  it("finds the structure at a path below a layer", () => {
    expect(structAt("isoband", ["smoother"])?.name).toBe("Smoother");
    expect(structAt("isoband", ["filter", "validate"])?.name).toBe("Isofilter validate");
    expect(structAt("isoband", ["filter", "bezier"])?.name).toBe("Isofilter bezier");
    expect(structAt("isoband", ["isobands", 3])?.name).toBe("Isoband");
    expect(structAt("isoband", ["isobands", 3, "label"])?.name).toBe("Text");
    expect(structAt("isoband", ["intersect", 0, "smoother"])?.name).toBe("Smoother");
    expect(structAt("location", ["label", "simulated_annealing"])?.name).toBe("LabelConfig simulated_annealing");
    expect(structAt("weather_objects", ["objects", 0])?.name).toBe("WeatherObjectsLayer objects");
    expect(structAt("isoband", ["attributes"])).toBeUndefined();
    expect(structAt("isoband", ["nonsense"])).toBeUndefined();
    expect(structAt("isoband", [])).toBeUndefined();
  });

  it("adds the members the readers accept beyond the tables", () => {
    expect(structSchema("AttributeSelection")?.settings.qid).toBeDefined();
    expect(structSchema("Positions")?.settings.margin).toBeDefined();
    expect(structSchema("Intersect")?.name).toBe("Intersection");
  });
});

describe("nested checks", () => {
  const codes = (v: object) => checkLayerSettings(layer(v)).map((i) => [i.severity, i.code, (i.path ?? []).join(".")]);

  it("unknown members of strict structures are errors, of ignoring ones warnings", () => {
    expect(codes({ layer_type: "isoband", smoother: { method: "box", radius: 2, sigma: 3 } })).toEqual([["error", "schema-unknown-setting", "smoother.sigma"]]);
    expect(codes({ layer_type: "isoband", filter: { type: "gaussian", radius: 10, iteration: 2 } })).toEqual([["warning", "schema-unknown-setting", "filter.iteration"]]);
    expect(codes({ layer_type: "isoband", isobands: [{ lolimit: 0, hilimit: 1, qid: "a" }, { lolimt: 1 }] })).toEqual([["error", "schema-unknown-setting", "isobands.1.lolimt"]]);
  });

  it("allowed values and ranges follow the readers", () => {
    expect(codes({ layer_type: "isoband", smoother: { method: "gauss" } })).toEqual([["error", "schema-value", "smoother.method"]]);
    expect(codes({ layer_type: "isoband", smoother: { method: "pyramid" } })).toEqual([["error", "schema-value", "smoother.method"]]);
    expect(codes({ layer_type: "isoband", smoother: { method: "savgol", boundary: "mirror", morphology: "opening" } })).toEqual([]);
    expect(codes({ layer_type: "isoband", smoother: { method: "median", radius: 51, passes: 11 } })).toEqual([
      ["error", "schema-value", "smoother.radius"],
      ["error", "schema-value", "smoother.passes"],
    ]);
    expect(codes({ layer_type: "isoline", filter: { type: "taubin", radius: 101 } })).toEqual([["error", "schema-value", "filter.radius"]]);
    expect(codes({ layer_type: "isoline", filter: { type: "spline" } })).toEqual([["error", "schema-value", "filter.type"]]);
    expect(codes({ layer_type: "isoband", subdivide: 12 })).toEqual([["warning", "schema-value", "subdivide"]]);
  });

  it("bezier and validate take a number or boolean, or an object", () => {
    expect(codes({ layer_type: "isoband", filter: { bezier: 1 } })).toEqual([["error", "schema-value", "filter.bezier"]]);
    expect(codes({ layer_type: "isoband", filter: { bezier: 5, validate: false } })).toEqual([]);
    expect(codes({ layer_type: "isoband", filter: { bezier: { accuracy: 150, maxdepth: 30 }, validate: { tries: 0, debug: true } } })).toEqual([
      ["error", "schema-value", "filter.bezier.accuracy"],
      ["warning", "schema-value", "filter.bezier.maxdepth"],
      ["error", "schema-value", "filter.validate.tries"],
    ]);
  });

  it("Text takes translations by language; deprecated members warn", () => {
    expect(codes({ layer_type: "isoband", isobands: [{ lolimit: 0, label: { fi: "a", en: "b", default: "c" } }] })).toEqual([]);
    expect(codes({ layer_type: "isoband", isobands: [{ lolimit: 0, label: { fi: 3 } }] })).toEqual([["error", "schema-type", "isobands.0.label.fi"]]);
    expect(codes({ layer_type: "number", label: { format: "%.1f" } })).toEqual([["warning", "schema-value", "label.format"]]);
  });
});

describe("layer schema", () => {
  it("parses isoband settings", () => {
    const s = layerSchema("isoband")!;
    expect(s.layerType).toBe("isoband");
    for (const n of ["isobands", "autoqid", "autoclass"]) {
      expect(s.settings[n]?.doc.length, n).toBeGreaterThan(5);
      expect(settingDoc("isoband", n)).toBe(s.settings[n]);
    }
    expect(settingDoc("isoband", "css")).toBe(commonSettings().css);
    expect(settingDoc(undefined, "css")).toBeDefined();
    expect(settingDoc("isoband", "nonsense")).toBeUndefined();
  });

  it("parses a markdown-table layer", () => {
    const s = layerSchema("isolabel")!;
    expect(s.settings.min_isoline_length).toMatchObject({ type: "double", default: "50" });
    expect(layerSchema("null")).toBeDefined();
    expect(layerSchema("nope")).toBeUndefined();
  });

  it("unknown setting warns", () => {
    const l = layer({ layer_type: "isoband", parameter: "T", isoband_typo: 1 });
    const w = checkLayerSettings(l);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ severity: "warning", code: "schema-unknown-setting", file: "/p.json", path: ["isoband_typo"] });
  });

  it("known setting no warning", () => {
    const l = layer({ layer_type: "isoband", qid: "q", tag: "g", layers: [], attributes: {}, parameter: "T", autoqid: "x", css: "a.css", isobands: [] });
    expect(checkLayerSettings(l)).toEqual([]);
  });

  it("unknown layer_type silent", () => {
    expect(checkLayerSettings(layer({ layer_type: "mystery", whatever: 1 }))).toEqual([]);
    expect(checkLayerSettings(layer({ whatever: 1 }))).toEqual([]);
  });

  it("derived layer types inherit settings; null layers are not checked", () => {
    expect(settingDoc("isolabel", "minarea")).toBe(layerSchema("isoline")!.settings.minarea);
    expect(settingDoc("icemap", "pgname")).toBeDefined();
    expect(checkLayerSettings(layer({ layer_type: "isolabel", minarea: 1, label: {} }))).toEqual([]);
    expect(checkLayerSettings(layer({ layer_type: "null", filter: {} }))).toEqual([]);
  });

  it("multi-form types are not checked; string settings accept numbers", () => {
    expect(checkLayerSettings(layer({ layer_type: "time", timestamp: ["a", "b"] }))).toEqual([]);
    expect(checkLayerSettings(layer({ layer_type: "isoband", parameter: 5 }))).toEqual([]);
  });

  it("schema-type fires only for clear mismatches", () => {
    const w = checkLayerSettings(layer({ layer_type: "isoband", parameter: { a: 1 }, multiplier: "abc", offset: "1.5", precision: "x" }));
    expect(w.map((i) => [i.code, i.path])).toEqual([
      ["schema-type", ["parameter"]],
      ["schema-type", ["multiplier"]],
      ["schema-type", ["precision"]],
    ]);
    expect(checkLayerSettings(layer({ layer_type: "isoband", multiplier: 2, projection: { crs: "EPSG:4326", xsize: 400 } }))).toEqual([]);
  });
});

describe("schema is up to date", () => {
  const ref = referencePath();
  const present = fs.existsSync(ref);
  if (!present) console.warn(`schema drift check skipped: ${ref} not found (set WMS_PLUGIN_DIR)`);
  it.skipIf(!present)("layers.json matches the plugin reference", () => {
    const text = serializeSchema(buildSchema(fs.readFileSync(ref, "utf8")));
    expect(text).toBe(serializeSchema(layersJson as never));
    expect(fs.readFileSync(new URL("../src/schema/layers.json", import.meta.url), "utf8")).toBe(text);
  });
});

describe("completion lists", () => {
  it("layerTypes is sorted and layerSettings includes inherited and common settings", () => {
    const t = layerTypes();
    expect(t).toContain("isoband");
    expect([...t].sort()).toEqual(t);
    const iso = layerSettings("isolabel")!.map((d) => d.name);
    expect(iso).toContain(Object.keys(layerSchema("isoline")!.settings)[0]);
    expect(iso).toContain(Object.keys(commonSettings())[0]);
    expect(new Set(iso).size).toBe(iso.length);
    expect(layerSettings("nope")).toBeUndefined();
  });
});

describe("product and view settings", () => {
  const codes = (v: object) => checkProductSettings(layer(v)).map((i) => [i.severity, i.code, (i.path ?? []).join(".")]);

  it("checks the projection of the product and of the views", () => {
    expect(codes({ projection: { crs: "EPSG:4326", xsize: 400, bbox: "1,2,3,4" } })).toEqual([]);
    expect(codes({ projection: { crs: "EPSG:4326", xszie: 400 } })).toEqual([["error", "schema-unknown-setting", "projection.xszie"]]);
    expect(codes({ views: [{ projection: { size: 1, cntr: 3 } }] })).toEqual([["error", "schema-unknown-setting", "views.0.projection.cntr"]]);
  });

  it("titles may be translations; unknown product settings are not reported", () => {
    expect(codes({ title: { fi: "Lämpötila", en: "Temperature" }, abstract: "x", hidden: true, styles: [] })).toEqual([]);
    expect(codes({ title: { fi: 3 } })).toEqual([["error", "schema-type", "title.fi"]]);
  });

  it("defs take the members Defs.cpp reads and the common settings", () => {
    expect(codes({ defs: { symbols: {}, patterns: {}, get_legend_graphic: {}, producer: "x", layers: [] } })).toEqual([]);
    expect(codes({ defs: { symbls: {} } })).toEqual([["warning", "schema-unknown-setting", "defs.symbls"]]);
  });
});
