import { describe, expect, it } from "vitest";
import { fieldKind, wmsForm } from "../src/index.js";

const names = (layerType: string | undefined, value = {}, all = false) =>
  Object.fromEntries(wmsForm(layerType, value, all).map((g) => [g.id, g.settings.map((s) => s.name)]));

describe("the WMS settings form", () => {
  it("an isoband's settings in groups: limits with closed_range and interpolation, units, time, special, masks", () => {
    const g = names("isoband");
    expect(g.data).toEqual(expect.arrayContaining(["producer", "parameter", "level"]));
    expect(g.limits).toEqual(["isobands", "closed_range", "interpolation", "autoclass", "autoqid"]);
    expect(g.units).toEqual(["unit_conversion", "multiplier", "offset"]);
    expect(g.time).toEqual(["time_aggregate", "interval_start"]);
    expect(g.special).toEqual(["tfp", "heatmap"]);
    expect(g.masks).toEqual(["inside", "outside", "intersect"]);
    expect(g.debug).toEqual(["strict", "validate"]);
    // every documented isoband setting is in exactly one group
    const all = Object.values(g).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(expect.arrayContaining(["smoother", "filter", "sampling", "minarea", "desliver"]));
  });

  it("groups open when one of their settings is set; data is open; the rest folded", () => {
    const open = Object.fromEntries(wmsForm("isoband", { inside: { schema: "x" } }, false).map((g) => [g.id, g.open]));
    expect(open).toMatchObject({ data: true, masks: true, units: false, special: false });
  });

  it("menus with a description per value: interpolation by layer type, time_aggregate, unit_conversion open to other names", () => {
    const doc = (t: string, n: string) => wmsForm(t, {}, false).flatMap((g) => g.settings).find((s) => s.name === n)!;
    const band = fieldKind(doc("isoband", "interpolation"));
    expect(band).toMatchObject({ kind: "enum", values: ["linear", "midpoint", "logarithmic"] });
    expect(band.kind === "enum" && band.docs?.midpoint).toMatch(/nearest/);
    expect(fieldKind(doc("isoline", "interpolation"))).toMatchObject({ kind: "enum", values: ["linear", "logarithmic"] });
    expect(fieldKind(doc("isoband", "time_aggregate"))).toMatchObject({ kind: "enum", values: ["sum"] });
    expect(fieldKind(doc("isoband", "unit_conversion"))).toMatchObject({ kind: "enum", other: true, values: ["ms_to_knots", "celsius_to_fahrenheit", "celsius_to_kelvin"] });
    expect(fieldKind(doc("isoband", "tfp"))).toEqual({ kind: "struct", struct: "TFP" });
    expect(doc("isoband", "interval_start").unit).toBe("minutes");
    // the reference's double and (double) are numbers
    expect(fieldKind(doc("isoband", "multiplier"))).toEqual({ kind: "number", integer: false });
    expect(fieldKind(doc("isoband", "minarea"))).toEqual({ kind: "number", integer: false });
  });

  it("another layer type: its own settings and the common data ones; the view: the common ones", () => {
    const g = names("symbol");
    expect(g.data).toContain("producer");
    expect(Object.values(g).flat()).toContain("symbol");
    expect(names(undefined).data).toContain("producer");
  });
});
