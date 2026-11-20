import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { buildSchema, referencePath, serializeSchema } from "../scripts/gen-schema.js";
import layersJson from "../src/schema/layers.json" with { type: "json" };
import { fromJson, type RObject } from "../src/resolve/rnode.js";
import { checkLayerSettings, commonSettings, layerSchema, layerSettings, layerTypes, settingDoc } from "../src/schema/schema.js";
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
    expect(checkLayerSettings(layer({ layer_type: "isoband", multiplier: 2, projection: { a: 1 } }))).toEqual([]);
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
