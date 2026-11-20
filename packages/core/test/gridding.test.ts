import { describe, expect, it } from "vitest";
import { adviseGriddedParameter, checkGriddedLayer, checkGriddingDefinition, listGriddedProducers, type GriddedProducer } from "../src/gridding/gridding.js";
import { memFs } from "../src/fs.js";
import { fromJson, type RObject } from "../src/resolve/rnode.js";
import { openCheckout } from "../src/tree/tree.js";
import type { JsonValue } from "../src/types.js";

const node = (v: object) => fromJson(v as JsonValue, { file: "/c/gridding/x.json", path: [] });
const codes = (v: object, name = "x") => checkGriddingDefinition(node(v), name).map((i) => [i.severity, i.code, (i.path ?? []).join(".")]);
const valid = {
  area: "europe",
  source: "observations",
  producer: "opendata",
  parameters: [
    { name: "Temperature" },
    { name: "Humidity", prior_lapse_rate: 0, qc_threshold: 15, lolimit: 0, hilimit: 100 },
  ],
};

describe("checkGriddingDefinition: what the plugin rejects", () => {
  it("accepts a valid definition without advice", () => {
    expect(codes(valid)).toEqual([]);
  });

  it("rejects unknown settings, missing required ones and bad values", () => {
    expect(codes({ ...valid, dem: "x.tif" })).toEqual([["error", "gridding-invalid", "dem"]]);
    expect(codes({ source: "observations", producer: "x", parameters: [{ name: "Temperature" }] })).toEqual([["error", "gridding-invalid", ""]]);
    expect(codes({ ...valid, source: "radar" })).toEqual([["error", "gridding-invalid", "source"]]);
    expect(codes({ ...valid, parameters: [{ name: "Temperature", methd: "barnes" }] })).toEqual([["error", "gridding-invalid", "parameters.0.methd"]]);
    expect(codes({ ...valid, parameters: [{ name: "Temperature", method: "kriging", lolimit: 5, hilimit: 1 }] })).toEqual([
      ["error", "gridding-invalid", "parameters.0.method"],
      ["error", "gridding-invalid", "parameters.0.lolimit"],
    ]);
    expect(codes({ ...valid, parameters: [{ name: "Temperature" }, { name: "Temperature" }] })).toEqual([["error", "gridding-invalid", "parameters.1"]]);
    expect(codes(valid, "bad/name")).toEqual([["error", "gridding-invalid", ""]]);
  });

  it("checks the variant rules", () => {
    const v = (variants: object[], extra: object = {}) => codes({ ...valid, ...extra, variants });
    expect(v([{ name: "terrain" }, { name: "barnes", parameters: { Temperature: { method: "barnes" } } }], { default: "terrain" })).toEqual([]);
    expect(v([{ name: "terrain" }])).toEqual([]); // one variant: default optional
    expect(v([{ name: "a" }, { name: "b" }])).toEqual([["error", "gridding-invalid", "variants"]]);
    expect(v([{ name: "a" }, { name: "b" }], { default: "c" })).toEqual([["error", "gridding-invalid", "default"]]);
    expect(v([{ name: "a" }, { name: "a" }], { default: "a" })).toEqual([["error", "gridding-invalid", "variants.1"]]);
    expect(v([{ name: "a", source: "querydata" }])).toEqual([["error", "gridding-invalid", "variants.0.source"]]);
    expect(v([{ name: "a", parameters: { Pressure: { method: "barnes" } } }])).toEqual([["error", "gridding-invalid", "variants.0.parameters.Pressure"]]);
    expect(v([{ name: "a", parameters: { Temperature: { source: "TA" } } }])).toEqual([["error", "gridding-invalid", "variants.0.parameters.Temperature"]]);
    expect(codes({ ...valid, default: "a" })).toEqual([["error", "gridding-invalid", "default"]]);
  });
});

describe("checkGriddingDefinition: advice", () => {
  it("advises per parameter as the gridding validation found", () => {
    const issues = checkGriddingDefinition(
      node({ ...valid, parameters: [{ name: "Humidity" }, { name: "Pressure" }, { name: "WindDirection" }, { name: "Temperature" }] }),
      "x",
    );
    const msgs = issues.map((i) => i.message);
    expect(issues.every((i) => i.code === "gridding-advice")).toBe(true);
    expect(msgs.some((m) => m.startsWith("Humidity: the default prior_lapse_rate"))).toBe(true);
    expect(msgs.some((m) => m.startsWith('Humidity: set "lolimit": 0'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('Humidity: set "hilimit": 100'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('Pressure: reduced pressure has no height dependency'))).toBe(true);
    expect(msgs.some((m) => m.startsWith("WindDirection: a direction cannot be gridded"))).toBe(true);
    expect(msgs.some((m) => m.startsWith("Temperature"))).toBe(false);
  });

  it("advises on the resolved variants once", () => {
    const issues = checkGriddingDefinition(
      node({
        ...valid,
        parameters: [{ name: "Pressure", method: "barnes" }],
        default: "a",
        variants: [{ name: "a" }, { name: "b", parameters: { Pressure: { method: "terrain" } } }],
      }),
      "x",
    );
    expect(issues.map((i) => i.message)).toEqual([
      "Pressure (variant b): the default prior_lapse_rate -6.5 is meant for temperatures; set 0 so that the height dependency comes from the data",
      'Pressure (variant b): reduced pressure has no height dependency; use "method": "barnes"',
    ]);
  });
});

describe("gridded producers of the checkout and the layers using them", () => {
  const fs = memFs({
    "/c/wms/customers/fmi/products/p.json": "{}",
    "/c/gridding/obs.json": JSON.stringify({ ...valid, default: "terrain", variants: [{ name: "terrain" }, { name: "barnes" }] }),
    "/c/gridding/broken.json": "{",
    "/c/gridding/notes.txt": "x",
  });
  const co = openCheckout(fs, "/c");

  it("lists the definition files with their variants and parameters", () => {
    const g = listGriddedProducers(co);
    expect([...g.keys()].sort()).toEqual(["broken", "obs"]);
    const obs = g.get("obs")!;
    expect(obs.variants).toEqual(["terrain", "barnes"]);
    expect(obs.defaultVariant).toBe("terrain");
    expect(obs.parameters).toEqual([{ name: "Temperature" }, { name: "Humidity", lolimit: 0, hilimit: 100 }]);
    expect(obs.issues).toEqual([]);
    expect(g.get("broken")!.issues.map((i) => i.code)).toContain("json-syntax");
  });

  it("checks the variant, parameter, layer type and levels of a layer", () => {
    const g = listGriddedProducers(co);
    const layer = (v: object) => fromJson(v as JsonValue, { file: "/c/p.json", path: [] }) as RObject;
    const check = (v: { producer?: string } & Record<string, unknown>) => checkGriddedLayer(layer(v), v.producer, g).map((i) => [i.code, (i.path ?? []).join(".")]);
    expect(check({ producer: "obs@barnes", layer_type: "isoband", parameter: "Humidity", isobands: [{ lolimit: 0, hilimit: 50 }] })).toEqual([]);
    expect(check({ producer: "obs@nope", layer_type: "isoline", parameter: "Temperature" })).toEqual([["gridded-variant-unknown", "producer"]]);
    expect(check({ producer: "obs", layer_type: "symbol", parameter: "Pressure" })).toEqual([
      ["gridded-layer-type", "layer_type"],
      ["gridded-parameter-unknown", "parameter"],
    ]);
    expect(check({ producer: "obs", layer_type: "isoband", parameter: "Humidity", isobands: [{ lolimit: 90, hilimit: 100 }, { lolimit: 100, hilimit: 110 }] })).toEqual([
      ["gridded-range", "isobands.1.hilimit"],
    ]);
    expect(check({ producer: "ecmwf", layer_type: "symbol" })).toEqual([]); // not gridded
  });

  it("producers without a gridding directory", () => {
    expect(listGriddedProducers(openCheckout(memFs({ "/d/wms/customers/x/products/p.json": "{}" }), "/d")).size).toBe(0);
    const empty: Map<string, GriddedProducer> = new Map();
    expect(checkGriddedLayer({ kind: "object", entries: new Map(), origin: { file: "/x", path: [] } }, "obs", empty)).toEqual([]);
  });
});

describe("product validation", () => {
  it("checks the layers that use a gridded producer, with the producer inherited from the product", async () => {
    const { validateProduct } = await import("../src/validate/validate.js");
    const { listProducts } = await import("../src/tree/tree.js");
    const fs = memFs({
      "/c/gridding/obs.json": JSON.stringify({ ...valid, default: "a", variants: [{ name: "a" }, { name: "b" }] }),
      "/c/dali/customers/fmi/products/g.json": JSON.stringify({
        producer: "obs@c",
        views: [{ layers: [{ layer_type: "isoband", parameter: "Humidity", isobands: [{ lolimit: 0, hilimit: 120 }] }] }],
      }),
    });
    const co = openCheckout(fs, "/c");
    const p = listProducts(co, "dali")[0];
    const codes = validateProduct(co, p).map((i) => i.code).filter((c) => c.startsWith("gridded"));
    expect(codes.sort()).toEqual(["gridded-range", "gridded-variant-unknown"]);
  });
});

describe("adviseGriddedParameter", () => {
  it("gives settings that pass the checks without advice", () => {
    for (const name of ["Temperature", "DewPoint", "Humidity", "WindSpeedMS", "WindGust", "Pressure", "SnowDepth", "Precipitation1h", "TotalCloudCover", "SomethingElse"]) {
      const a = adviseGriddedParameter(name, "SRC");
      expect(a.entry, name).toBeDefined();
      expect(a.entry!.source).toBe("SRC");
      const issues = checkGriddingDefinition(node({ ...valid, parameters: [a.entry] }), "x");
      expect(issues.filter((i) => i.severity !== "info"), name).toEqual([]);
    }
  });

  it("refuses parameters that cannot be gridded", () => {
    const a = adviseGriddedParameter("WindDirection");
    expect(a.status).toBe("unsupported");
    expect(a.entry).toBeUndefined();
    expect(adviseGriddedParameter("Humidity").status).toBe("validated");
  });
});
