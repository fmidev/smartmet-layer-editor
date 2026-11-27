// The press catalogue: ready-made components a press product is built from (tables of domestic towns, European
// cities and holiday destinations, Finland and regional maps, the forecast text, …), made from what the customer has
// (area presets, symbol sets, colour scales, shapes, superblocks). A component is inserted as an ordinary group of
// layers, a copy to edit freely: the catalogue keeps no link to it.

import type { JsonValue } from "../types.js";
import { MAP_BLOCK_TYPE } from "./blocks.js";
import { symbolsOfMapping } from "./table.js";

type Obj = { [k: string]: JsonValue };

/** What the catalogue can use of a customer (the press blocks of the server, PressBlocksDto). */
export interface CatalogContext {
  areas: { name: string; problem?: string; bounds?: [number, number, number, number]; aspect?: number; /** the grid data of the area (contours) */ gridProducer?: string;
    /** the preset's projection object: a layer drawn in the area's frame (the pressure centres) */ projection?: { [k: string]: JsonValue } }[];
  symbolSets: { set: string; parameter?: string; values?: Record<string, string>; scale?: number; problem?: string }[];
  isobands: { name: string; value: string; css?: string }[];
  shapes: { name: string; value: string }[];
  superblocks: { name: string; title?: string; problem?: string }[];
}

export type CatalogGroup = "tables" | "maps" | "texts";
export const CATALOG_GROUPS: { id: CatalogGroup; title: string }[] = [
  { id: "tables", title: "Tables" }, { id: "maps", title: "Maps" }, { id: "texts", title: "Texts and blocks" },
];

export interface CatalogItem {
  id: string;
  group: CatalogGroup;
  title: string;
  /** one line: what it holds */
  detail: string;
  /** the base of the qid of the inserted group */
  base: string;
  /** why the customer cannot have it (nothing is inserted) */
  problem?: string;
  /** the size of the component in page points, for the preview sketch */
  size: [number, number];
  /** the kind of sketch the catalogue shows */
  sketch: "table" | "map" | "maps4" | "text" | "block";
  /** the component at x, y with the group qid */
  make(qid: string, x: number, y: number): Obj;
}

type Place = [string, number, number];
const loc = ([name, longitude, latitude]: Place): Obj => ({ name, longitude, latitude });

/** Ten domestic towns from south to north. */
export const DOMESTIC_TOWNS: Place[] = [
  ["Helsinki", 24.94, 60.17], ["Turku", 22.27, 60.45], ["Tampere", 23.76, 61.5], ["Lahti", 25.66, 60.98], ["Jyväskylä", 25.73, 62.24],
  ["Kuopio", 27.68, 62.89], ["Joensuu", 29.76, 62.6], ["Vaasa", 21.62, 63.1], ["Oulu", 25.47, 65.01], ["Rovaniemi", 25.72, 66.5],
];
/** Ten European capitals (Finnish names, as the papers print them). */
export const EUROPEAN_CITIES: Place[] = [
  ["Berliini", 13.41, 52.52], ["Kööpenhamina", 12.57, 55.68], ["Lontoo", -0.13, 51.51], ["Madrid", -3.7, 40.42], ["Oslo", 10.75, 59.91],
  ["Pariisi", 2.35, 48.86], ["Praha", 14.42, 50.09], ["Rooma", 12.5, 41.9], ["Tukholma", 18.07, 59.33], ["Tallinna", 24.75, 59.44],
];
/** Ten holiday destinations of Finnish travellers. */
export const HOLIDAY_DESTINATIONS: Place[] = [
  ["Alanya", 32.0, 36.54], ["Barcelona", 2.16, 41.39], ["Gran Canaria", -15.43, 28.1], ["Kreeta", 24.02, 35.51], ["Lissabon", -9.14, 38.72],
  ["Mallorca", 2.65, 39.57], ["Nizza", 7.27, 43.7], ["Phuket", 98.39, 7.88], ["Rodos", 28.22, 36.43], ["Teneriffa", -16.25, 28.46],
];
/** Finnish towns by importance: the towns of a map are taken from the start of this list. */
export const FINNISH_TOWNS: Place[] = [
  ["Helsinki", 24.94, 60.17], ["Tampere", 23.76, 61.5], ["Oulu", 25.47, 65.01], ["Turku", 22.27, 60.45], ["Jyväskylä", 25.73, 62.24],
  ["Kuopio", 27.68, 62.89], ["Lahti", 25.66, 60.98], ["Pori", 21.8, 61.48], ["Joensuu", 29.76, 62.6], ["Lappeenranta", 28.19, 61.06],
  ["Vaasa", 21.62, 63.1], ["Rovaniemi", 25.72, 66.5], ["Seinäjoki", 22.84, 62.79], ["Hämeenlinna", 24.46, 61.0], ["Kotka", 26.95, 60.47],
  ["Mikkeli", 27.27, 61.69], ["Kajaani", 27.73, 64.23], ["Kokkola", 23.13, 63.84], ["Kouvola", 26.7, 60.87], ["Savonlinna", 28.88, 61.87],
  ["Rauma", 21.51, 61.13], ["Salo", 23.13, 60.39], ["Porvoo", 25.66, 60.39], ["Iisalmi", 27.19, 63.56], ["Varkaus", 27.87, 62.31],
  ["Kemi", 24.56, 65.74], ["Raahe", 24.48, 64.68], ["Ylivieska", 24.55, 64.08], ["Kuusamo", 29.19, 65.96], ["Sodankylä", 26.59, 67.42],
  ["Ivalo", 27.55, 68.66], ["Utsjoki", 27.03, 69.91], ["Kittilä", 24.91, 67.66], ["Maarianhamina", 19.94, 60.1], ["Hanko", 22.95, 59.82],
  ["Pietarsaari", 22.7, 63.67], ["Imatra", 28.78, 61.17], ["Pieksämäki", 27.15, 62.3], ["Forssa", 23.62, 60.81], ["Heinola", 26.04, 61.21],
  ["Kemijärvi", 27.42, 66.71], ["Kuhmo", 29.52, 64.13], ["Nurmes", 29.13, 63.54], ["Lieksa", 30.02, 63.32], ["Suomussalmi", 28.92, 64.89],
  ["Pudasjärvi", 26.99, 65.36], ["Nivala", 24.97, 63.93], ["Viitasaari", 25.86, 63.08], ["Äänekoski", 25.73, 62.6], ["Keuruu", 24.71, 62.26],
  ["Jämsä", 25.19, 61.86], ["Valkeakoski", 24.03, 61.27], ["Kankaanpää", 22.39, 61.8], ["Kauhajoki", 22.18, 62.43], ["Alavus", 23.62, 62.59],
  ["Uusikaupunki", 21.41, 60.8], ["Loviisa", 26.23, 60.46], ["Hamina", 27.2, 60.57], ["Kitee", 30.14, 62.1], ["Ilomantsi", 30.93, 62.67],
  ["Suonenjoki", 27.12, 62.62], ["Kiuruvesi", 26.62, 63.65], ["Lapinlahti", 27.39, 63.37], ["Pielavesi", 26.76, 63.23], ["Sonkajärvi", 27.52, 63.67],
  ["Vieremä", 27.0, 63.74], ["Keitele", 26.35, 63.18], ["Tornio", 24.15, 65.85], ["Kurikka", 22.4, 62.62],
];

/** Finland itself (the Finland maps spread their towns over this, not over the area's margins). */
export const FINLAND_BOUNDS: [number, number, number, number] = [19.0, 59.4, 32.0, 70.4];

/**
 * Up to `n` towns inside the bounds (a margin of 5 % kept free), most important first, no two closer than `spacing`
 * times the diagonal of the bounds: the towns of a map, spread over it.
 */
export function townsIn(bounds: [number, number, number, number], n: number, list: Place[] = FINNISH_TOWNS, spacing = 1 / 6): Place[] {
  const [w, s, e, nn] = bounds;
  const mx = (e - w) * 0.05, my = (nn - s) * 0.05;
  const k = Math.cos((((s + nn) / 2) * Math.PI) / 180);
  const dist = (a: Place, b: Place) => Math.hypot((a[1] - b[1]) * k, a[2] - b[2]);
  const minSep = Math.hypot((e - w) * k, nn - s) * spacing;
  const out: Place[] = [];
  for (const t of list) {
    if (t[1] < w + mx || t[1] > e - mx || t[2] < s + my || t[2] > nn - my) continue;
    if (out.some((o) => dist(o, t) < minSep)) continue;
    out.push(t);
    if (out.length >= n) break;
  }
  return out;
}

const FONT = "Roboto";
/** The countries of the world (Natural Earth, in the SmartMet GIS database). */
/** The isobar interval of the pressure map, hPa: also the interval of its centres (method persistence). */
const ISOBAR = 5;
const COUNTRIES: Obj = { schema: "natural_earth", table: "admin_0_countries", minarea: 100, mindistance: 1 };
const r1 = (v: number) => Math.round(v * 10) / 10;

function pickSet(ctx: CatalogContext, prefer: RegExp, needValues: boolean) {
  const ok = ctx.symbolSets.filter((s) => !s.problem && (s.parameter ?? "WeatherSymbol3") === "WeatherSymbol3" && (!needValues || (s.values && Object.keys(s.values).length > 0)));
  return ok.find((s) => prefer.test(s.set)) ?? ok[0];
}
// a press scale first (the colours of the papers), then the plain temperature scale
const temperatureScale = (ctx: CatalogContext) =>
  ctx.isobands.find((b) => /lammot/i.test(b.name)) ?? ctx.isobands.find((b) => /^temperature_press/.test(b.name))
  ?? ctx.isobands.find((b) => b.name === "temperature") ?? ctx.isobands.find((b) => /^temp/i.test(b.name) && !/diff/i.test(b.name));
const finlandShape = (ctx: CatalogContext) => ctx.shapes.find((s) => s.name === "finland");
const area = (ctx: CatalogContext, name: string) => ctx.areas.find((a) => a.name === name && !a.problem);

/** A text block title at the top of a component (a text block's y is the baseline of its first line). */
const title = (qid: string, text: string, width: number, size = 8): Obj => ({
  qid: `${qid}_title`, layer_type: "textblock", x: 0, y: size, width, text: { fi: text }, attributes: { "font-family": FONT, "font-size": `${size}px`, "font-weight": "bold" },
});

interface TableSpec { id: string; label: string; detail: string; places: Place[]; days: number[]; producer?: string }

/** A weather table: names, then a symbol and the day's highest temperature for each day, every other row striped. */
function tableItem(ctx: CatalogContext, t: TableSpec): CatalogItem {
  const set = pickSet(ctx, /table/i, true);
  const col = 34, nameCol = 62, row = 11, head = 10;
  // the title (8 pt) above the table: the whole component inside its box, so that components placed apart stay apart
  const width = nameCol + t.days.length * col, height = 14 + head + t.places.length * row;
  return {
    id: t.id, group: "tables", title: t.label, detail: t.detail, base: t.id.replace(/-/g, "_"), size: [width, height], sketch: "table",
    ...(set ? {} : { problem: "The customer has no weather symbol set with a value mapping (symbols/<set>/mapping.json)" }),
    make(qid, x, y) {
      const table: Obj = {
        qid: `${qid}_table`, layer_type: "table", x: 0, y: 14, ...(t.producer ? { producer: t.producer } : {}),
        times: { days: t.days, hour: 15, localtime: "legacy" },
        geometry: { row_height: row, column_width: col, header_column_width: nameCol, header_row_height: head },
        column_header: { format: "%~a", dx: 12, dy: 7.5 },
        row_header: { dx: 2, dy: 8 },
        locations: t.places.map(loc),
        cells: [
          { type: "symbol", parameter: "WeatherSymbol3", dx: 10, dy: 5.5, symbols: set ? symbolsOfMapping({ set: set.set, values: set.values ?? {} }) : [], scale: r1((set?.scale ?? 0.5) * 0.9) },
          { type: "number", parameter: "Temperature", aggregate: { function: "max", hours: [8, 19] }, dx: 24, dy: 8, format: { precision: 0, plus: "below_ten" } },
        ],
        stripes: { every: 2 },
        attributes: { "font-family": FONT, "font-size": "7px" },
      };
      return { qid, layer_type: "group", x, y, layers: [title(qid, t.label.toUpperCase().replace(/ \(.*\)$/, ""), width), table] };
    },
  };
}

/** A weather map block of an area: temperature colours, the border, symbols and temperatures at towns. */
function mapBlock(ctx: CatalogContext, qid: string, areaName: string, x: number, y: number, width: number, aspect: number, towns: Place[], day: number | undefined, font: number): Obj {
  const scale = temperatureScale(ctx), shape = finlandShape(ctx), set = pickSet(ctx, /classic|modern/i, false);
  // the colours read the area's grid data (a block producer of point data cannot draw them)
  const grid = ctx.areas.find((a) => a.name === areaName)?.gridProducer;
  return {
    qid, layer_type: MAP_BLOCK_TYPE, x, y, width, height: r1(width * aspect), area: areaName,
    ...(day !== undefined ? { at: { day, hour: 12, localtime: "utc" } } : {}),
    ...(scale ? {
      contours: [{ parameter: "Temperature", ...(grid ? { producer: grid } : {}), isobands: scale.value, ...(scale.css ? { css: scale.css } : {}), isoband_attributes: { stroke: "#ffffff", "stroke-width": 0.5 } }],
      ...(shape && areaName !== "europe" ? { inside: shape.value } : {}),
      ...(shape && areaName !== "europe" ? { overlay: [{ map: shape.value, attributes: { fill: "none", stroke: "#999999", "stroke-width": 0.5 } }] } : {}),
    } : {}),
    // Europe: the land under the colours (where the grid has no data) and the borders over them
    ...(areaName === "europe" ? {
      background: { map: COUNTRIES, attributes: { fill: "#eeeeea", stroke: "none" } },
      overlay: [{ map: COUNTRIES, attributes: { fill: "none", stroke: "#999999", "stroke-width": 0.4 } }],
    } : {}),
    towns: towns.map(loc),
    // the symbol at the town, the temperature under it
    ...(set ? { symbols: set.set } : {}),
    items: [
      ...(set ? [{ type: "symbol", parameter: "WeatherSymbol3", dx: 0, dy: r1(-font * 0.4) }] : []),
      { type: "number", parameter: "Temperature", dx: 0, dy: r1(set ? font * 1.3 : font * 0.35), format: { precision: 0, plus: "below_ten" } },
    ],
    attributes: { "font-family": FONT, "font-size": `${font}px`, "font-weight": "bold", "text-anchor": "middle" },
  };
}

/** The catalogue of a customer, in display order. */
export function catalogue(ctx: CatalogContext): CatalogItem[] {
  const items: CatalogItem[] = [
    tableItem(ctx, { id: "table-domestic", label: "Kotimaa (domestic towns)", detail: "Ten towns from Helsinki to Rovaniemi, five days: symbol and highest temperature", places: DOMESTIC_TOWNS, days: [1, 2, 3, 4, 5] }),
    tableItem(ctx, { id: "table-europe", label: "Eurooppa (European cities)", detail: "Ten capitals, three days (data press_pointforecast; change it in the table's Data)", places: EUROPEAN_CITIES, days: [1, 2, 3], producer: "press_pointforecast" }),
    tableItem(ctx, { id: "table-holiday", label: "Lomakohteet (holiday destinations)", detail: "Ten destinations from Alanya to Teneriffa, three days (data press_pointforecast)", places: HOLIDAY_DESTINATIONS, days: [1, 2, 3], producer: "press_pointforecast" }),
  ];

  const fi = area(ctx, "finland");
  const noArea = (name: string) => `The customer has no area preset '${name}' (areas/${name}.json)`;
  const finlandAspect = fi?.aspect ?? 1.64;
  items.push({
    id: "map-finland", group: "maps", title: "Suomi (Finland map)", detail: "Temperature colours, the border, symbols and temperatures at twelve towns", base: "finland_map",
    size: [150, r1(150 * finlandAspect)], sketch: "map", ...(fi ? {} : { problem: noArea("finland") }),
    make: (qid, x, y) => mapBlock(ctx, qid, "finland", x, y, 150, finlandAspect, townsIn(FINLAND_BOUNDS, 12, FINNISH_TOWNS, 1 / 10), 1, 9),
  });
  const small = 69, gap = 0.5;
  items.push({
    id: "map-finland-4days", group: "maps", title: "Suomi 4 päivää (four small maps)", detail: "Finland on the next four days in a 2 × 2 grid, each with its weekday", base: "finland_days",
    size: [2 * small + gap, r1(2 * small * finlandAspect)], sketch: "maps4", ...(fi ? {} : { problem: noArea("finland") }),
    make(qid, x, y) {
      const h = r1(small * finlandAspect);
      const layers: Obj[] = [];
      [1, 2, 3, 4].forEach((day, i) => {
        const mx = (i % 2) * (small + gap), my = Math.floor(i / 2) * h;
        layers.push(mapBlock(ctx, `${qid}_${day}`, "finland", mx, my, small, finlandAspect, townsIn(FINLAND_BOUNDS, 7, FINNISH_TOWNS, 1 / 6), day, 5));
        layers.push({ qid: `${qid}_day${day}`, layer_type: "timetext", format: "%~a", day, x: mx + 2, y: my + 10, attributes: { "font-family": FONT, "font-size": "8px" } });
      });
      return { qid, layer_type: "group", x, y, layers };
    },
  });
  for (const a of ctx.areas) {
    if (a.problem || !a.bounds || ["finland", "europe", "skandinavia", "world"].includes(a.name)) continue;
    if (a.bounds[1] < 59 || a.bounds[3] > 71 || a.bounds[0] < 19 || a.bounds[2] > 32) continue; // not a part of Finland
    const towns = townsIn(a.bounds, 8);
    const aspect = a.aspect ?? 1;
    items.push({
      id: `map-region-${a.name}`, group: "maps", title: `Alue: ${a.name} (regional map)`, base: `${a.name}_map`.replace(/[^\w]/g, "_"),
      detail: towns.length ? `Temperature colours and the weather at ${towns.map((t) => t[0]).join(", ")}` : "No town of the list lies in the area",
      size: [160, r1(160 * aspect)], sketch: "map", ...(towns.length ? {} : { problem: "No town of the catalogue lies inside the area" }),
      make: (qid, x, y) => mapBlock(ctx, qid, a.name, x, y, 160, aspect, towns, 1, 9),
    });
  }
  const eu = area(ctx, "europe");
  items.push({
    id: "map-europe", group: "maps", title: "Eurooppa (Europe map)", detail: "Temperature colours and the weather in eight capitals", base: "europe_map",
    size: [200, r1(200 * (eu?.aspect ?? 0.73))], sketch: "map", ...(eu ? {} : { problem: noArea("europe") }),
    make: (qid, x, y) => ({ ...mapBlock(ctx, qid, "europe", x, y, 200, eu?.aspect ?? 0.73, EUROPEAN_CITIES.filter(([n]) => !["Tallinna", "Kööpenhamina"].includes(n)), 1, 8), producer: "press_pointforecast" }),
  });

  // a pressure map: isobars every ISOBAR hPa, the highs and lows by method persistence with the same interval (a
  // centre needs a closed drawn isobar), in the frame of the area's projection sized as the map
  const pa = ["skandinavia", "europe"].map((n) => area(ctx, n)).find((a) => a?.projection !== undefined);
  const pAspect = pa?.aspect ?? 0.85;
  items.push({
    id: "map-pressure", group: "maps", title: "Painekartta (pressure map)", base: "pressure_map",
    detail: `Isobars every ${ISOBAR} hPa with the highs (K) and lows (M) of the whole forecast, steady from map to map${pa ? ` (${pa.name})` : ""}`,
    size: [200, r1(200 * pAspect)], sketch: "map", ...(pa ? {} : { problem: "The customer has no area preset 'skandinavia' or 'europe' with a projection" }),
    make(qid, x, y) {
      const a = pa!, width = 200, height = r1(width * pAspect);
      const at: Obj = { day: 1, hour: 12, localtime: "utc" };
      const producer: Obj = a.gridProducer ? { producer: a.gridProducer } : {};
      const isolines: Obj[] = [];
      for (let v = 940; v <= 1060; v += ISOBAR) isolines.push({ value: v });
      const map: Obj = {
        qid: `${qid}_map`, layer_type: MAP_BLOCK_TYPE, x: 0, y: 0, width, height, area: a.name, at,
        background: { map: COUNTRIES, attributes: { fill: "#eeeeea", stroke: "#999999", "stroke-width": 0.4 } },
        contours: [{ parameter: "Pressure", ...producer, isolines, isoline_attributes: { fill: "none", stroke: "#000000", "stroke-width": 0.6 } }],
      };
      const centres: Obj = {
        qid: `${qid}_centres`, layer_type: "centres", parameter: "Pressure", ...producer, at,
        method: "persistence", interval: ISOBAR,
        projection: { ...a.projection!, xsize: width, ysize: height },
        high: { text: "K" }, low: { text: "M" },
        value: { format: { precision: 0 }, dy: 12 },
        attributes: { "font-family": FONT, "font-size": "14px", "font-weight": "bold", "text-anchor": "middle" },
      };
      return { qid, layer_type: "group", x, y, layers: [map, centres] };
    },
  });

  items.push({
    id: "text-forecast", group: "texts", title: "Ennusteteksti (forecast text)", detail: "The national forecast text (source suomineito), 6 pt, hyphenated", base: "forecast_text",
    size: [220, 40], sketch: "text",
    make: (qid, x, y) => ({ qid, layer_type: "textblock", x, y, width: 220, source: "suomineito", hyphenate: "qdpress", line_height: 7.2, attributes: { "font-family": FONT, "font-size": "6px" } }),
  });
  const sun = ctx.superblocks.find((s) => s.name === "sun_times" && !s.problem);
  items.push({
    id: "block-sun", group: "texts", title: "Aurinko (sunrise and sunset)", detail: "Sunrise and sunset of four towns under a title and a rule", base: "sun_times",
    size: [219, 30], sketch: "block", ...(sun ? {} : { problem: "The customer has no superblock sun_times (superblocks/sun_times.json)" }),
    make: (qid, x, y) => ({ qid, layer_type: "superblock", definition: "sun_times", x, y, settings: {} }),
  });
  items.push({
    id: "text-made", group: "texts", title: "Ennuste luotu (time stamp)", detail: "When the forecast was made, 6 pt", base: "forecast_made",
    size: [80, 8], sketch: "text",
    make: (qid, x, y) => ({ qid, layer_type: "timetext", kind: "now", format: "Ennuste luotu: %-d.%-m. %-H.%M", x, y: y + 6, attributes: { "font-family": FONT, "font-size": "6px" } }),
  });
  return items;
}
