// The repeat layer (press-layers.md 8.9): its inner layers drawn once per time of `times` (or `count` times) at the
// positions of a grid. What the editor shows of it: the times the entries make, the copies and their positions, the
// paths a copy can set, and the problems the server would throw on.

import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonPath, JsonValue } from "../types.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (v: JsonValue | undefined, d: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : d);
const num = (v: JsonValue | undefined): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The most copies a repeat may make. */
export const MAX_REPEAT_COPIES = 1000;

/** A time of a copy: the day from the product day and the hour in the zone of the entries. */
export interface RepeatTime { day: number; hour: number }

/** One copy: its time (none for a count repeat), its offset from the repeat and its grid position. */
export interface RepeatCopy { index: number; time?: RepeatTime; x: number; y: number; gridX: number; gridY: number }

export type RepeatEntryForm = "every" | "days" | "one";

/** The form of a times entry: stepped (`from`, `every`, `count`), a list of days at one hour, or one time. */
export function entryForm(entry: JsonValue | undefined): RepeatEntryForm | undefined {
  if (!isObj(entry)) return undefined;
  if (entry.from !== undefined || entry.every !== undefined) return "every";
  if (entry.days !== undefined) return "days";
  return "one";
}

const timeOf = (day: number, hours: number): RepeatTime => {
  const t = day * 24 + hours;
  return { day: Math.floor(t / 24), hour: ((t % 24) + 24) % 24 };
};

/** The times of the entries in copy order (a stepped entry's hours roll over into the next days). */
export function repeatTimes(times: JsonValue | undefined): RepeatTime[] {
  if (!Array.isArray(times)) return [];
  const out: RepeatTime[] = [];
  for (const e of times) {
    if (!isObj(e)) continue;
    const form = entryForm(e);
    if (form === "every") {
      const from = isObj(e.from) ? e.from : {};
      const every = int(e.every, 0), count = int(e.count, 0), day = int(from.day, 0), hour = int(from.hour, 12);
      for (let k = 0; k < count && out.length <= MAX_REPEAT_COPIES; k++) out.push(timeOf(day, hour + k * every));
    } else if (form === "days") {
      const hour = int(e.hour, 12);
      for (const d of Array.isArray(e.days) ? e.days : []) out.push({ day: int(d, 0), hour });
    } else out.push({ day: int(e.day, 0), hour: int(e.hour, 12) });
  }
  return out;
}

/** The zone of one entry: "product", "utc" or a zone name. */
function entryZone(e: Obj): string {
  const from = isObj(e.from) ? e.from : {};
  const tz = typeof e.hour_tz === "string" ? e.hour_tz : typeof from.hour_tz === "string" ? from.hour_tz : undefined;
  if (tz !== undefined) return tz;
  return (e.localtime ?? from.localtime) === "utc" ? "utc" : "product";
}

/** The zone of the entries: "product" (default), "utc", a zone name, or "mixed" when they differ. */
export function repeatZone(times: JsonValue | undefined): string {
  const zones = new Set(Array.isArray(times) ? times.filter(isObj).map(entryZone) : []);
  if (zones.size > 1) return "mixed";
  return [...zones][0] ?? "product";
}

const ZONE_KEYS = ["localtime", "hour_tz"];
const withoutZone = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([k]) => !ZONE_KEYS.includes(k)));
const zoneKeys = (zone: string): Obj => (zone === "product" ? {} : zone === "utc" ? { localtime: "utc" } : { hour_tz: zone });

/** The entry with its zone written at the entry level only. */
function rezoned(e: Obj, zone: string): Obj {
  const out = withoutZone(e);
  if (isObj(out.from)) out.from = withoutZone(out.from);
  return { ...out, ...zoneKeys(zone) };
}

/** Edits giving every entry of the repeat at `path` one zone ("product", "utc" or a zone name). */
export function zoneEdits(path: JsonPath, times: JsonValue | undefined, zone: string): JsonEdit[] {
  if (!Array.isArray(times)) return [];
  const out: JsonEdit[] = [];
  times.forEach((e, i) => {
    if (!isObj(e)) return;
    const v = rezoned(e, zone);
    if (JSON.stringify(v) !== JSON.stringify(e)) out.push({ op: "set", path: [...path, "times", i], value: v });
  });
  return out;
}

/** The entry in another form, starting at its first time, in its zone. */
export function convertEntry(entry: JsonValue | undefined, form: RepeatEntryForm): Obj {
  const e = isObj(entry) ? entry : {};
  const t = repeatTimes([e])[0] ?? { day: 0, hour: 12 };
  const zone = zoneKeys(entryZone(e));
  if (form === "every") return { from: { day: t.day, hour: t.hour }, every: 24, count: 2, ...zone };
  if (form === "days") return { days: [t.day], hour: t.hour, ...zone };
  return { day: t.day, hour: t.hour, ...zone };
}

export function formatRepeatTime(t: RepeatTime): string {
  return `day ${t.day} ${String(t.hour).padStart(2, "0")}:00`;
}

/** The number of copies: the times of the entries, else `count`. */
export function repeatCount(layer: JsonValue | undefined): number {
  if (!isObj(layer)) return 0;
  return Array.isArray(layer.times) ? repeatTimes(layer.times).length : Math.max(0, int(layer.count, 0));
}

/** The copies of a repeat: times, grid positions, and each copy's offset (its own x or y replaces the grid's). */
export function repeatCopies(layer: JsonValue | undefined): RepeatCopy[] {
  if (!isObj(layer)) return [];
  const times = Array.isArray(layer.times) ? repeatTimes(layer.times) : undefined;
  const n = Math.min(MAX_REPEAT_COPIES, times ? times.length : Math.max(0, int(layer.count, 0)));
  const grid = isObj(layer.grid) ? layer.grid : {};
  const columns = Math.max(1, int(grid.columns, n));
  const copies = Array.isArray(layer.copies) ? layer.copies : [];
  const out: RepeatCopy[] = [];
  for (let i = 0; i < n; i++) {
    const gridX = (i % columns) * num(grid.dx), gridY = Math.floor(i / columns) * num(grid.dy);
    const c = isObj(copies[i]) ? copies[i] as Obj : {};
    out.push({ index: i, ...(times ? { time: times[i]! } : {}), x: typeof c.x === "number" ? c.x : gridX, y: typeof c.y === "number" ? c.y : gridY, gridX, gridY });
  }
  return out;
}

/** The most copies a chain of repeats inside the layers makes (1 without repeats): the product of the counts. */
const nestedCopies = (layers: JsonValue | undefined): number => !Array.isArray(layers) ? 1 : Math.max(1, ...layers.map((l) =>
  !isObj(l) ? 1 : l.layer_type === "repeat" ? Math.max(1, repeatCount(l)) * nestedCopies(l.layers) : nestedCopies(l.layers)));

const MAX_DAY = 366;

const mapWithoutQid = (layers: JsonValue | undefined): boolean =>
  Array.isArray(layers) && layers.some((l) => isObj(l) && ((l.layer_type === "weathermap" && typeof l.qid !== "string") || mapWithoutQid(l.layers)));

/**
 * The qids of repeat layers written more than once under the same chain of enclosing repeats (the server refuses
 * them: their copies would have the same names). The same qid inside different repeats is fine.
 */
export function repeatQidClashes(product: JsonValue | undefined): string[] {
  const seen = new Set<string>(), twice = new Set<string>();
  const visit = (v: JsonValue | undefined, chain: string) => {
    if (Array.isArray(v)) { v.forEach((x) => visit(x, chain)); return; }
    if (!isObj(v)) return;
    let inner = chain;
    if (v.layer_type === "repeat" && typeof v.qid === "string") {
      inner = `${chain}/${v.qid}`;
      if (seen.has(inner)) twice.add(v.qid); else seen.add(inner);
    }
    visit(v.layers, inner);
  };
  if (isObj(product)) visit(product.views, "");
  return [...twice];
}

type Key = [string, JsonValue];
const dayHour = (prefix: string, o: Obj | undefined, d = 0, h = 12): Key[] =>
  [[`${prefix}.day`, typeof o?.day === "number" ? o.day : d], [`${prefix}.hour`, typeof o?.hour === "number" ? o.hour : h]];
const isTimed = (e: JsonValue): boolean => isObj(e) && (isObj(e.at) || e.day !== undefined || e.hour !== undefined);

/**
 * The time keys the server writes into every copy of a repeat (copy 0 too), with the values they start from: the
 * time paths a copy's `set` can name even when the inner layer does not write them (press-layers.md 8.9). For one
 * inner layer and the layers inside it.
 */
export function repeatTimeKeys(layer: JsonValue | undefined): Key[] {
  if (!isObj(layer)) return [];
  const q = typeof layer.qid === "string" ? layer.qid : undefined;
  if (typeof layer.time === "string") return q ? [[`${q}.time`, layer.time]] : [];
  const out: Key[] = [];
  if (q) {
    const data = isObj(layer.condition) && isObj(layer.condition.data) ? layer.condition.data : undefined;
    if (data && data.day !== undefined && data.hour !== undefined) out.push(...dayHour(`${q}.condition.data`, data));
    const at = isObj(layer.at) ? layer.at : undefined;
    switch (layer.layer_type) {
      case "timetext":
        out.push(...dayHour(q, layer));
        if (isObj(layer.second)) out.push(...dayHour(`${q}.second`, layer.second));
        break;
      case "pointgrid": case "extreme": case "centres":
        if (at?.latest !== true) out.push(...dayHour(`${q}.at`, at));
        break;
      case "weathermap": {
        const times = Array.isArray(layer.times) ? layer.times : [];
        if (at) { if (at.latest !== true) out.push(...dayHour(`${q}.at`, at)); }
        else if (Array.isArray(layer.towns) && !times.some(isTimed)) out.push(...dayHour(`${q}.at`, undefined));
        times.forEach((e, i) => {
          if (!isObj(e)) return;
          if (isObj(e.at)) out.push(...dayHour(`${q}.times.${i}.at`, e.at));
          else if (e.day !== undefined || e.hour !== undefined) out.push(...dayHour(`${q}.times.${i}`, e));
        });
        (Array.isArray(layer.contours) ? layer.contours : []).forEach((c, i) => { if (isObj(c) && isObj(c.at)) out.push(...dayHour(`${q}.contours.${i}.at`, c.at)); });
        break;
      }
      case "table": {
        const t = isObj(layer.times) ? layer.times : undefined;
        const days = Array.isArray(t?.days) ? t.days : [];
        const hours = Array.isArray(t?.hours) ? t.hours : undefined;
        const hour = typeof t?.hour === "number" ? t.hour : 12;
        days.forEach((d, i) => out.push([`${q}.times.days.${i}`, d]));
        days.forEach((_, i) => out.push([`${q}.times.hours.${i}`, hours?.[i] ?? hour]));
        break;
      }
      case "chart": {
        const period = isObj(layer.period) ? layer.period : undefined;
        out.push([`${q}.period.to.day`, isObj(period?.to) && typeof period.to.day === "number" ? period.to.day : 0]);
        if (isObj(period?.from)) out.push([`${q}.period.from.day`, typeof period.from.day === "number" ? period.from.day : 0]);
        break;
      }
    }
  }
  if (Array.isArray(layer.layers)) for (const l of layer.layers) out.push(...repeatTimeKeys(l));
  return out;
}

/** The value a copy's `set` of `<inner qid>.<path>` starts from: as written in the inner layers, else as normalised. */
export function repeatSetValue(layer: JsonValue | undefined, key: string): JsonValue | undefined {
  if (!isObj(layer)) return undefined;
  // a key of the path may have dots itself: the set key of an inner repeat's copy ("hours.copies.1.set.t.format")
  const at = (v: JsonValue | undefined, parts: string[]): JsonValue | undefined => {
    if (parts.length === 0) return v;
    if (Array.isArray(v)) return /^\d+$/.test(parts[0]!) ? at(v[Number(parts[0])], parts.slice(1)) : undefined;
    if (!isObj(v)) return undefined;
    for (let n = 1; n <= parts.length; n++) {
      const k = parts.slice(0, n).join(".");
      if (k in v) { const r = at(v[k], parts.slice(n)); if (r !== undefined) return r; }
    }
    return undefined;
  };
  const find = (ls: JsonValue | undefined): JsonValue | undefined => {
    if (!Array.isArray(ls)) return undefined;
    for (const l of ls) {
      if (!isObj(l)) continue;
      if (typeof l.qid === "string" && key.startsWith(`${l.qid}.`)) {
        const v = at(l, key.slice(l.qid.length + 1).split("."));
        if (v !== undefined) return v;
      }
      const inner = find(l.layers);
      if (inner !== undefined) return inner;
    }
    return undefined;
  };
  const written = find(layer.layers);
  if (written !== undefined) return written;
  for (const l of Array.isArray(layer.layers) ? layer.layers : []) for (const [k, v] of repeatTimeKeys(l)) if (k === key) return v;
  return undefined;
}

/** The inner layer (nested repeats' layers too) whose qid begins the set key, and the path after it. */
function innerOfKey(layers: JsonValue | undefined, key: string): { layer: Obj; rest: string[] } | undefined {
  if (!Array.isArray(layers)) return undefined;
  for (const l of layers) {
    if (!isObj(l)) continue;
    if (typeof l.qid === "string" && key.startsWith(`${l.qid}.`)) return { layer: l, rest: key.slice(l.qid.length + 1).split(".") };
    const inner = innerOfKey(l.layers, key);
    if (inner) return inner;
  }
  return undefined;
}

const holdsLayers = (v: JsonValue | undefined): boolean =>
  Array.isArray(v) ? v.some(holdsLayers) : isObj(v) && (typeof v.layer_type === "string" || Object.values(v).some(holdsLayers));

/**
 * A new `set` key of a copy: the value it starts from, or why a copy cannot set it. A set never holds layers (the
 * copies would no longer be one layer edited once); an inner repeat's copies may be set before it has any, and its
 * count or times only in the form it uses.
 */
export function repeatSetStart(layer: JsonValue | undefined, key: string): { value: JsonValue } | { problem: string } {
  const noLayers = { problem: `A copy cannot replace layers (${key}): change the inner layers' settings instead` };
  const found = isObj(layer) ? innerOfKey(layer.layers, key) : undefined;
  if (found?.rest[0] === "layers") return noLayers;
  if (found?.layer.layer_type === "repeat" && found.rest.length === 1) {
    const r = found.layer, q = r.qid as string, timed = Array.isArray(r.times);
    if (found.rest[0] === "count" && timed) return { problem: `${q} makes its copies over times: set ${q}.times instead` };
    if (found.rest[0] === "times" && !timed) return { problem: `${q} makes a number of copies: set ${q}.count instead` };
    if (found.rest[0] === "copies") return { value: Array.isArray(r.copies) ? r.copies : [] };
  }
  const v = repeatSetValue(layer, key);
  if (v === undefined) return { problem: `No inner layer has ${key}: give <inner qid>.<path> of a value written in it` };
  return holdsLayers(v) ? noLayers : { value: v };
}

/** Weather maps whose towns and contours stay on the view time: a shifted copy cannot move them. */
const mapsOnViewTime = (layers: JsonValue | undefined): string[] => !Array.isArray(layers) ? [] : layers.flatMap((l) => {
  if (!isObj(l)) return [];
  const own = l.layer_type === "weathermap" && l.at === undefined && Array.isArray(l.towns)
    && !(Array.isArray(l.times) && l.times.some(isTimed))
    && Array.isArray(l.contours) && l.contours.some((c) => isObj(c) && c.at === undefined && c.time === undefined) ? [String(l.qid ?? "a weather map")] : [];
  return [...own, ...mapsOnViewTime(l.layers)];
});

/**
 * What the server would refuse in a repeat, as sentences. `outer`: the copies of the enclosing repeats (the product
 * of their counts), for the limit over the nesting.
 */
export function repeatProblems(layer: JsonValue | undefined, outer = 1): string[] {
  if (!isObj(layer)) return [];
  const out: string[] = [];
  const hasTimes = layer.times !== undefined, hasCount = layer.count !== undefined;
  if (!hasTimes && !hasCount) out.push("Give times or a count of copies");
  if (hasTimes && hasCount) out.push("Times and count together: remove one");
  if (hasCount && !hasTimes && !(Number.isInteger(layer.count) && (layer.count as number) >= 1)) out.push("The count is a whole number from 1");
  if (Array.isArray(layer.times)) {
    if (repeatZone(layer.times) === "mixed") out.push("The entries use different zones");
    layer.times.forEach((e, i) => {
      if (!isObj(e)) { out.push(`Entry ${i + 1} is not an object`); return; }
      const from = isObj(e.from) ? e.from : {};
      const hour = entryForm(e) === "every" ? from.hour : e.hour;
      if (hour !== undefined && !(Number.isInteger(hour) && (hour as number) >= 0 && (hour as number) <= 23)) out.push(`Entry ${i + 1}: the hour is 0…23`);
      if (entryForm(e) === "every" && !(Number.isInteger(e.every) && (e.every as number) > 0)) out.push(`Entry ${i + 1}: every is a whole number of hours from 1`);
      if (entryForm(e) === "every" && !(Number.isInteger(e.count) && (e.count as number) >= 1)) out.push(`Entry ${i + 1}: the count is a whole number from 1`);
      const days = entryForm(e) === "every" ? [from.day] : entryForm(e) === "days" ? (Array.isArray(e.days) ? e.days : []) : [e.day];
      if (days.some((d) => d !== undefined && !(typeof d === "number" && Math.abs(d) <= MAX_DAY))) out.push(`Entry ${i + 1}: the day is -${MAX_DAY}…${MAX_DAY}`);
      if (entryForm(e) === "every" && typeof e.every === "number" && typeof e.count === "number" && e.every * e.count > MAX_DAY * 24)
        out.push(`Entry ${i + 1}: every × count is at most ${MAX_DAY} days (${MAX_DAY * 24} hours)`);
    });
  }
  const n = repeatCount(layer);
  if (n > MAX_REPEAT_COPIES) out.push(`At most ${MAX_REPEAT_COPIES} copies`);
  const copies = Array.isArray(layer.copies) ? layer.copies.length : 0;
  if (copies > n && n <= MAX_REPEAT_COPIES) out.push(`${copies} copy settings for ${n} ${n === 1 ? "copy" : "copies"}`);
  const inAll = outer * Math.max(1, n) * nestedCopies(layer.layers);
  if (n <= MAX_REPEAT_COPIES && inAll > MAX_REPEAT_COPIES) out.push(`${inAll} copies in all with the nested repeats: at most ${MAX_REPEAT_COPIES}`);
  if (mapWithoutQid(layer.layers)) out.push("An inner weather map has no qid");
  const times = Array.isArray(layer.times) ? repeatTimes(layer.times) : [];
  if (times.some((t) => t.day !== times[0]!.day || t.hour !== times[0]!.hour))
    for (const q of mapsOnViewTime(layer.layers)) out.push(`${q}: give the weather map an 'at' (its towns and contours are on the view time)`);
  return out;
}

const SKIP_KEYS = new Set(["qid", "layer_type", "layers"]);
const MAX_SET_PATHS = 500;

/** The `set` keys a copy can use: `<inner qid>.<path>` of every value written in the inner layers. */
export function repeatSetPaths(layer: JsonValue | undefined): string[] {
  const out: string[] = [];
  const leaves = (v: JsonValue, prefix: string) => {
    if (out.length >= MAX_SET_PATHS) return;
    if (Array.isArray(v)) v.forEach((x, i) => leaves(x, `${prefix}.${i}`));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) leaves(x, `${prefix}.${k}`);
    else out.push(prefix);
  };
  const visit = (layers: JsonValue | undefined) => {
    if (!Array.isArray(layers)) return;
    for (const l of layers) {
      if (!isObj(l)) continue;
      if (typeof l.qid === "string") for (const [k, x] of Object.entries(l)) if (!SKIP_KEYS.has(k)) leaves(x, `${l.qid}.${k}`);
      visit(l.layers);
    }
  };
  if (isObj(layer)) visit(layer.layers);
  // the time keys always: a copy's own time is the most common set
  const written = out.slice(0, MAX_SET_PATHS);
  const timeKeys = isObj(layer) && Array.isArray(layer.layers) ? layer.layers.flatMap((l) => repeatTimeKeys(l).map(([k]) => k)) : [];
  return [...written, ...timeKeys.filter((k) => !written.includes(k))];
}

/** The first time written in the layers (an `at`, else a time text's day and hour), with its zone. */
export function firstInnerTime(layers: JsonValue | undefined): Obj | undefined {
  if (!Array.isArray(layers)) return undefined;
  for (const l of layers) {
    if (!isObj(l)) continue;
    const at = isObj(l.at) ? l.at : undefined;
    const src = at && (at.day !== undefined || at.hour !== undefined) ? at : l.layer_type === "timetext" && (l.day !== undefined || l.hour !== undefined) ? l : undefined;
    if (src) return { day: int(src.day, 0), hour: int(src.hour, 12), ...(src.localtime === "utc" ? { localtime: "utc" } : {}), ...(typeof src.hour_tz === "string" ? { hour_tz: src.hour_tz } : {}) };
    const inner = firstInnerTime(l.layers);
    if (inner) return inner;
  }
  return undefined;
}

/** Edits turning a count repeat at `path` into a daily times entry from the inner layers' first time. */
export function timesFromCountEdits(path: JsonPath, layer: JsonValue | undefined): JsonEdit[] {
  if (!isObj(layer)) return [];
  const t = firstInnerTime(layer.layers) ?? { day: 0, hour: 12 };
  const { localtime, hour_tz, ...from } = t;
  const zone: Obj = { ...(localtime !== undefined ? { localtime } : {}), ...(hour_tz !== undefined ? { hour_tz } : {}) };
  const out: JsonEdit[] = [];
  if (layer.count !== undefined) out.push({ op: "remove", path: [...path, "count"] });
  out.push({ op: "set", path: [...path, "times"], value: [{ from, every: 24, count: Math.max(1, repeatCount(layer)), ...zone }] });
  return out;
}

/** Edits turning a times repeat at `path` into position-only copies, as many as it has now. */
export function countFromTimesEdits(path: JsonPath, layer: JsonValue | undefined): JsonEdit[] {
  if (!isObj(layer)) return [];
  const out: JsonEdit[] = [];
  if (layer.times !== undefined) out.push({ op: "remove", path: [...path, "times"] });
  out.push({ op: "set", path: [...path, "count"], value: Math.max(1, repeatCount(layer)) });
  return out;
}
