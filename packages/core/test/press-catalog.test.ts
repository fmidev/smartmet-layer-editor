import { describe, expect, it } from "vitest";
import { catalogue, FINNISH_TOWNS, insertLayerEdits, newPressProduct, townsIn, type CatalogContext, type JsonValue } from "../src/index.js";

const ctx: CatalogContext = {
  areas: [
    { name: "finland", bounds: [17.6, 58.9, 33.7, 70.8], aspect: 1.64 },
    { name: "savo", bounds: [25.4, 61.3, 30.8, 63.9], aspect: 1.07 },
    { name: "europe", bounds: [-30, 25, 60, 75], aspect: 0.73, gridProducer: "ecmwf_eurooppa_pinta" },
    { name: "broken", problem: "has no projection" },
    { name: "skandinavia", bounds: [2.04, 50.03, 41.94, 71.47], aspect: 0.85, gridProducer: "ecmwf_eurooppa_pinta_xh",
      projection: { crs: "+proj=stere +lat_0=90 +lat_ts=60 +lon_0=23 +R=6371220 +units=m +no_defs", bboxcrs: "EPSG:4326", x1: 2.04, y1: 50.03, x2: 41.94, y2: 71.47 } },
  ],
  symbolSets: [
    { set: "fmi/table", parameter: "WeatherSymbol3", values: { "1": "symbol_1", "2": "symbol_2", "21": "symbol_21" }, scale: 0.9 },
    { set: "fmi/classic", parameter: "WeatherSymbol3", values: { "1": "s1" }, scale: 0.15 },
  ],
  isobands: [{ name: "temperature", value: "json:isobands/temperature.json", css: "/customers/x/layers/isobands/temperature.css" }],
  shapes: [{ name: "finland", value: "json:shapes/finland.json" }],
  superblocks: [{ name: "sun_times" }],
};
type Obj = { [k: string]: JsonValue };

describe("press catalogue", () => {
  it("lists tables, maps of the customer's areas (one regional map per regional area) and texts", () => {
    const items = catalogue(ctx);
    expect(items.map((i) => i.id)).toEqual(["table-domestic", "table-europe", "table-holiday", "map-finland", "map-finland-4days", "map-region-savo", "map-europe", "map-pressure", "text-forecast", "block-sun", "text-made"]);
    expect(items.filter((i) => i.problem)).toEqual([]);
  });

  it("a table: a titled group, symbols of the customer's table set, stripes, the weekdays", () => {
    const t = catalogue(ctx).find((i) => i.id === "table-europe")!.make("eu", 160, 290);
    expect(t).toMatchObject({ qid: "eu", layer_type: "group", x: 160, y: 290 });
    const [title, table] = t.layers as Obj[];
    // the title's baseline 8 below the top, the table under it: nothing above the group's y
    expect(title).toMatchObject({ qid: "eu_title", layer_type: "textblock", y: 8, text: { fi: "EUROOPPA" } });
    expect(table!.y).toBe(14);
    expect(table).toMatchObject({ qid: "eu_table", layer_type: "table", producer: "press_pointforecast", times: { days: [1, 2, 3] }, stripes: { every: 2 }, column_header: { format: "%~a" } });
    expect((table!.locations as Obj[]).map((l) => l.name)).toContain("Tukholma");
    const cells = table!.cells as Obj[];
    expect(cells[0]).toMatchObject({ type: "symbol", symbols: [{ value: 1, symbol: "fmi/table/symbol_1" }, { value: 2, symbol: "fmi/table/symbol_2" }, { value: 21, symbol: "fmi/table/symbol_21" }] });
    expect(cells[1]).toMatchObject({ type: "number", parameter: "Temperature" });
  });

  it("maps: colours of the temperature scale, clipped to Finland with its border; four small maps with weekdays", () => {
    const m = catalogue(ctx).find((i) => i.id === "map-finland")!.make("fi", 0, 0);
    expect(m).toMatchObject({ layer_type: "weathermap", area: "finland", width: 150, height: 246, inside: "json:shapes/finland.json", symbols: "fmi/classic" });
    expect(m.overlay).toEqual([{ map: "json:shapes/finland.json", attributes: { fill: "none", stroke: "#999999", "stroke-width": 0.5 } }]);
    expect((m.contours as Obj[])[0]).toMatchObject({ isobands: "json:isobands/temperature.json", css: "/customers/x/layers/isobands/temperature.css" });
    // the towns spread over Finland, Lapland included; the temperature under the symbol
    const names = (m.towns as Obj[]).map((t) => t.name);
    expect(names).toContain("Rovaniemi");
    expect(names).toContain("Ivalo");
    expect(names).toContain("Helsinki");
    expect(m.items).toEqual([{ type: "symbol", parameter: "WeatherSymbol3", dx: 0, dy: -3.6 }, { type: "number", parameter: "Temperature", dx: 0, dy: 11.7, format: { precision: 0, plus: "below_ten" } }]);
    const four = catalogue(ctx).find((i) => i.id === "map-finland-4days")!.make("d", 8, 152);
    const layers = four.layers as Obj[];
    expect(layers.filter((l) => l.layer_type === "weathermap").map((l) => [l.x, l.y, (l.at as Obj).day])).toEqual([[0, 0, 1], [69.5, 0, 2], [0, 113.2, 3], [69.5, 113.2, 4]]);
    expect(layers.filter((l) => l.layer_type === "timetext").map((l) => l.day)).toEqual([1, 2, 3, 4]);
    // Europe: no Finland mask; the colours from the area's grid, the towns from the point forecast
    const eu = catalogue(ctx).find((i) => i.id === "map-europe")!.make("e", 0, 0);
    expect(eu).not.toHaveProperty("inside");
    expect(eu.producer).toBe("press_pointforecast");
    expect((eu.contours as Obj[])[0]!.producer).toBe("ecmwf_eurooppa_pinta");
    // the land under the colours and the borders over them, from the countries of the GIS database
    expect(eu.background).toMatchObject({ map: { schema: "natural_earth", table: "admin_0_countries" } });
    expect((eu.overlay as Obj[])[0]).toMatchObject({ map: { table: "admin_0_countries" }, attributes: { fill: "none" } });
  });

  it("a regional map takes the towns inside its area, apart from each other", () => {
    const savo = catalogue(ctx).find((i) => i.id === "map-region-savo")!;
    const towns = (savo.make("s", 0, 0).towns as Obj[]).map((t) => t.name);
    expect(towns).toContain("Kuopio");
    expect(towns).not.toContain("Helsinki");
    expect(towns.length).toBeGreaterThan(2);
    expect(townsIn([25.4, 61.3, 30.8, 63.9], 3)).toHaveLength(3);
    expect(FINNISH_TOWNS.length).toBeGreaterThan(60);
  });

  it("the maps prefer a press colour scale", () => {
    const press = { ...ctx, isobands: [...ctx.isobands, { name: "temperature_press_blue_to_red", value: "json:isobands/temperature_press_blue_to_red.json" }] };
    const m = catalogue(press).find((i) => i.id === "map-finland")!.make("fi", 0, 0);
    expect((m.contours as Obj[])[0]!.isobands).toBe("json:isobands/temperature_press_blue_to_red.json");
  });

  it("what the customer lacks is listed with the reason", () => {
    const poor = catalogue({ areas: [], symbolSets: [], isobands: [], shapes: [], superblocks: [] });
    const problems = Object.fromEntries(poor.filter((i) => i.problem).map((i) => [i.id, i.problem]));
    expect(problems["table-domestic"]).toMatch(/symbol set/);
    expect(problems["map-finland"]).toMatch(/area preset 'finland'/);
    expect(problems["block-sun"]).toMatch(/sun_times/);
    expect(poor.some((i) => i.id.startsWith("map-region"))).toBe(false);
  });

  it("is inserted as one layer of the page", () => {
    const p = newPressProduct({ title: "x", language: "fi", width: 158, height: 150, unit: "mm" });
    const r = insertLayerEdits(p, catalogue(ctx)[0]!.make("table_domestic", 20, 20), {});
    expect(r).toMatchObject({ ok: true, qid: "table_domestic" });
  });

  it("a pressure map: isobars every 5 hPa and the centres by persistence with the same interval, in the area's frame", () => {
    const g = catalogue(ctx).find((i) => i.id === "map-pressure")!.make("p", 10, 20);
    expect(g).toMatchObject({ qid: "p", layer_type: "group", x: 10, y: 20 });
    const [map, centres] = g.layers as Obj[];
    expect(map).toMatchObject({ qid: "p_map", layer_type: "weathermap", area: "skandinavia", x: 0, y: 0, width: 200, height: 170 });
    const contour = (map!.contours as Obj[])[0]!;
    expect(contour).toMatchObject({ parameter: "Pressure", producer: "ecmwf_eurooppa_pinta_xh" });
    const values = (contour.isolines as Obj[]).map((l) => l.value as number);
    expect(values[1]! - values[0]!).toBe(5);
    expect(values).toContain(1000);
    expect(centres).toMatchObject({
      qid: "p_centres", layer_type: "centres", parameter: "Pressure", producer: "ecmwf_eurooppa_pinta_xh", method: "persistence", interval: 5,
      projection: { crs: "+proj=stere +lat_0=90 +lat_ts=60 +lon_0=23 +R=6371220 +units=m +no_defs", x1: 2.04, xsize: 200, ysize: 170 },
      high: { text: "K" }, low: { text: "M" }, at: map!.at,
    });
    // without a projected area preset there is nothing to draw it in
    const none = catalogue({ ...ctx, areas: ctx.areas.filter((a) => a.name !== "skandinavia" && a.name !== "europe") }).find((i) => i.id === "map-pressure")!;
    expect(none.problem).toMatch(/skandinavia/);
  });
});
