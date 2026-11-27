import { describe, expect, it } from "vitest";
import {
  applyJsonEdits, convertEntry, entryForm, firstInnerTime, formatRepeatTime, moveKind, pressTree, repeatCopies, repeatEdits, repeatProblems, repeatQidClashes, repeatSetStart, repeatSetValue, repeatTimeKeys,
  repeatSetPaths, repeatTimes, repeatZone, timesFromCountEdits, ungroupEdits, zoneEdits, type JsonValue,
} from "../src/index.js";
import type { JsonEdit } from "../src/index.js";

const applyEdits = (v: JsonValue, edits: JsonEdit[]): JsonValue => {
  const out = applyJsonEdits(JSON.stringify(v), edits);
  if (!out.ok) throw new Error(out.reason);
  return JSON.parse(out.text) as JsonValue;
};

const strip = { from: { day: 1, hour: 14 }, every: 8, count: 4 };

describe("repeat times", () => {
  it("expands the entries in order: stepped (rolling over days), a list of days, one time", () => {
    expect(repeatTimes([strip, { days: [4, 3], hour: 15 }, { day: 5 }])).toEqual([
      { day: 1, hour: 14 }, { day: 1, hour: 22 }, { day: 2, hour: 6 }, { day: 2, hour: 14 },
      { day: 4, hour: 15 }, { day: 3, hour: 15 }, { day: 5, hour: 12 },
    ]);
    // the defaults: day 0, hour 12
    expect(repeatTimes([{ from: {}, every: 12, count: 3 }])).toEqual([{ day: 0, hour: 12 }, { day: 1, hour: 0 }, { day: 1, hour: 12 }]);
    expect(repeatTimes([{ from: { day: -1, hour: 6 }, every: 24, count: 2 }])).toEqual([{ day: -1, hour: 6 }, { day: 0, hour: 6 }]);
  });
  it("knows the form of an entry and converts between forms keeping the first time and the zone", () => {
    expect(entryForm(strip)).toBe("every");
    expect(entryForm({ days: [1], hour: 3 })).toBe("days");
    expect(entryForm({ day: 2 })).toBe("one");
    expect(convertEntry({ day: 2, hour: 6, localtime: "utc" }, "every")).toEqual({ from: { day: 2, hour: 6 }, every: 24, count: 2, localtime: "utc" });
    expect(convertEntry({ ...strip, hour_tz: "Europe/Helsinki" }, "days")).toEqual({ days: [1], hour: 14, hour_tz: "Europe/Helsinki" });
    expect(convertEntry({ days: [3, 4], hour: 9 }, "one")).toEqual({ day: 3, hour: 9 });
    // a zone written inside `from` moves to the entry
    expect(convertEntry({ from: { day: 1, hour: 2, localtime: "utc" }, every: 6, count: 2 }, "one")).toEqual({ day: 1, hour: 2, localtime: "utc" });
  });
  it("the zone of the entries: product, utc, a zone name, or mixed", () => {
    expect(repeatZone([strip])).toBe("product");
    expect(repeatZone([{ day: 1, localtime: "utc" }, { from: { localtime: "utc" }, every: 1, count: 1 }])).toBe("utc");
    expect(repeatZone([{ day: 1, hour_tz: "Europe/Stockholm" }])).toBe("Europe/Stockholm");
    expect(repeatZone([{ day: 1, localtime: "utc" }, { day: 2 }])).toBe("mixed");
  });
  it("one zone for all entries: written at each entry, removed from `from`", () => {
    const times: JsonValue[] = [{ from: { day: 1, hour: 14, localtime: "utc" }, every: 8, count: 4 }, { day: 5, hour_tz: "UTC" }];
    const out = applyEdits({ r: { times } }, zoneEdits(["r"], times, "product")) as { r: { times: JsonValue } };
    expect(out.r.times).toEqual([{ from: { day: 1, hour: 14 }, every: 8, count: 4 }, { day: 5 }]);
    const utc = applyEdits({ r: { times } }, zoneEdits(["r"], times, "utc")) as { r: { times: JsonValue } };
    expect(utc.r.times).toEqual([{ from: { day: 1, hour: 14 }, every: 8, count: 4, localtime: "utc" }, { day: 5, localtime: "utc" }]);
    const tz = applyEdits({ r: { times } }, zoneEdits(["r"], times, "Europe/Helsinki")) as { r: { times: JsonValue } };
    expect(tz.r.times).toEqual([{ from: { day: 1, hour: 14 }, every: 8, count: 4, hour_tz: "Europe/Helsinki" }, { day: 5, hour_tz: "Europe/Helsinki" }]);
  });
  it("formats a time with the day and the hour", () => {
    expect(formatRepeatTime({ day: 1, hour: 6 })).toBe("day 1 06:00");
    expect(formatRepeatTime({ day: -1, hour: 22 })).toBe("day -1 22:00");
  });
});

describe("repeat copies", () => {
  it("the copies of the times on a grid; a copy's x or y replaces only its own axis", () => {
    const r: JsonValue = { layer_type: "repeat", qid: "r", times: [{ days: [1, 4, 3, 2], hour: 12, localtime: "utc" }], grid: { columns: 2, dx: 70, dy: 113 },
      copies: [{}, { y: 5 }], layers: [] };
    expect(repeatCopies(r)).toEqual([
      { index: 0, time: { day: 1, hour: 12 }, x: 0, y: 0, gridX: 0, gridY: 0 },
      { index: 1, time: { day: 4, hour: 12 }, x: 70, y: 5, gridX: 70, gridY: 0 },
      { index: 2, time: { day: 3, hour: 12 }, x: 0, y: 113, gridX: 0, gridY: 113 },
      { index: 3, time: { day: 2, hour: 12 }, x: 70, y: 113, gridX: 70, gridY: 113 },
    ]);
  });
  it("without times, count position-only copies in one row by default", () => {
    expect(repeatCopies({ layer_type: "repeat", qid: "r", count: 3, grid: { dx: 10 }, layers: [] }).map((c) => [c.x, c.y, c.time])).toEqual([[0, 0, undefined], [10, 0, undefined], [20, 0, undefined]]);
  });
  it("names what the server would refuse", () => {
    expect(repeatProblems({ layer_type: "repeat", qid: "r", layers: [] })).toEqual(["Give times or a count of copies"]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", count: 2, times: [{ day: 1 }], layers: [] })).toEqual(["Times and count together: remove one"]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", count: 1, copies: [{}, {}], layers: [] })).toEqual(["2 copy settings for 1 copy"]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", times: [{ day: 1, localtime: "utc" }, { day: 2 }], layers: [] })).toEqual(["The entries use different zones"]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", times: [{ day: 1, hour: 24 }], layers: [] })).toEqual(["Entry 1: the hour is 0…23"]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", count: 1001, layers: [] })).toEqual(["At most 1000 copies"]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", times: [strip], layers: [{ layer_type: "repeat", qid: "x", count: 2, layers: [] }] })).toEqual([]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", times: [{ from: { day: 367 }, every: 1, count: 1 }, { days: [1, -400] }, { day: 400 }], layers: [] }))
      .toEqual(["Entry 1: the day is -366…366", "Entry 2: the day is -366…366", "Entry 3: the day is -366…366"]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", times: [{ from: { day: 0 }, every: 24, count: 367 }], layers: [] })).toEqual(["Entry 1: every × count is at most 366 days (8784 hours)"]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", count: 2, layers: [{ layer_type: "group", qid: "g", layers: [{ layer_type: "weathermap" }] }] })).toEqual(["An inner weather map has no qid"]);
  });
  it("the paths a copy can set: <inner qid>.<path> of the inner layers' values, nested ones too", () => {
    const r: JsonValue = { layer_type: "repeat", qid: "r", count: 2, layers: [
      { qid: "map", layer_type: "weathermap", contours: [{ isobands: "json:a.json" }] },
      { qid: "g", layer_type: "group", layers: [{ qid: "day", layer_type: "timetext", format: "%A", attributes: { fill: "red" } }] },
    ] };
    // the time text's day and hour are written into every copy (defaults 0 and 12), so a copy can set them
    expect(repeatSetPaths(r)).toEqual(["map.contours.0.isobands", "day.format", "day.attributes.fill", "day.day", "day.hour"]);
    expect(repeatSetValue(r, "day.hour")).toBe(12);
    expect(repeatSetValue(r, "day.format")).toBe("%A");
    expect(repeatSetValue(r, "day.nope")).toBeUndefined();
  });
  it("the time keys written into every copy, per layer type (press-layers.md 8.9)", () => {
    const keys = (l: JsonValue) => repeatTimeKeys(l);
    expect(keys({ qid: "t", layer_type: "timetext", day: 2, second: { day: 3 }, condition: { data: { day: 1, hour: 6 } } }))
      .toEqual([["t.condition.data.day", 1], ["t.condition.data.hour", 6], ["t.day", 2], ["t.hour", 12], ["t.second.day", 3], ["t.second.hour", 12]]);
    // condition.data without both day and hour: not written
    expect(keys({ qid: "t", layer_type: "image", condition: { data: { day: 1 } } })).toEqual([]);
    expect(keys({ qid: "p", layer_type: "pointgrid" })).toEqual([["p.at.day", 0], ["p.at.hour", 12]]);
    expect(keys({ qid: "c", layer_type: "centres", at: { hour: 6, localtime: "utc" } })).toEqual([["c.at.day", 0], ["c.at.hour", 6]]);
    expect(keys({ qid: "c", layer_type: "centres", at: { latest: true } })).toEqual([]);
    // an absolute time: only the time, nothing of the layer or inside it
    expect(keys({ qid: "g", layer_type: "group", time: "2026-11-27T12:00:00Z", condition: { data: { day: 1, hour: 6 } },
      layers: [{ qid: "t", layer_type: "timetext", day: 1 }] })).toEqual([["g.time", "2026-11-27T12:00:00Z"]]);
    expect(keys({ qid: "m", layer_type: "weathermap", towns: [], times: [{ at: { day: 1, hour: 6 }, dx: 10 }, { day: 2 }, { dx: 20 }], contours: [{ at: { day: 1 } }, {}] }))
      .toEqual([["m.times.0.at.day", 1], ["m.times.0.at.hour", 6], ["m.times.1.day", 2], ["m.times.1.hour", 12], ["m.contours.0.at.day", 1], ["m.contours.0.at.hour", 12]]);
    // towns without a time get the block at
    expect(keys({ qid: "m", layer_type: "weathermap", towns: [], times: [{ dx: 10 }] })).toEqual([["m.at.day", 0], ["m.at.hour", 12]]);
    expect(keys({ qid: "m", layer_type: "weathermap", at: { day: 1 } })).toEqual([["m.at.day", 1], ["m.at.hour", 12]]);
    expect(keys({ qid: "tb", layer_type: "table", times: { days: [0, 1], hour: 15 } }))
      .toEqual([["tb.times.days.0", 0], ["tb.times.days.1", 1], ["tb.times.hours.0", 15], ["tb.times.hours.1", 15]]);
    expect(keys({ qid: "ch", layer_type: "chart", period: { from: { day: -6 } } })).toEqual([["ch.period.to.day", 0], ["ch.period.from.day", -6]]);
    expect(keys({ qid: "ch", layer_type: "chart" })).toEqual([["ch.period.to.day", 0]]);
  });
  it("warns of a weather map whose towns and contours are on the view time in shifted copies", () => {
    const map = { qid: "m", layer_type: "weathermap", towns: [], contours: [{ parameter: "T" }] };
    expect(repeatProblems({ layer_type: "repeat", qid: "r", times: [{ days: [1, 2] }], layers: [map] })).toEqual(["m: give the weather map an 'at' (its towns and contours are on the view time)"]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", times: [{ days: [1, 2] }], layers: [{ ...map, at: { day: 1 } }] })).toEqual([]);
    expect(repeatProblems({ layer_type: "repeat", qid: "r", count: 2, layers: [map] })).toEqual([]);
  });
});

describe("repeat qids of a product", () => {
  it("names the repeat qids written more than once", () => {
    const r = (qid: string) => ({ layer_type: "repeat", qid, count: 1, layers: [] });
    expect(repeatQidClashes({ views: [{ layers: [r("a"), r("b"), { layer_type: "group", layers: [r("a")] }] }, { layers: [r("b"), r("c")] }] })).toEqual(["a", "b"]);
    expect(repeatQidClashes({ views: [{ layers: [r("a"), { qid: "a", layer_type: "image" }] }] })).toEqual([]);
  });
});

describe("repeat in the layer tree and its edits", () => {
  const product = (layers: JsonValue[]): JsonValue => ({ views: [{ qid: "v", layers }] });
  it("a repeat is a container placed by x/y", () => {
    const [view] = pressTree(product([{ layer_type: "repeat", qid: "r", count: 2, layers: [{ qid: "t", layer_type: "timetext" }] }]));
    const r = view!.children[0]!;
    expect(r.group).toBe(true);
    expect(r.children.map((c) => c.qid)).toEqual(["t"]);
    expect(moveKind(r)).toBe("xy");
  });
  it("wraps sibling layers into a repeat of two copies side by side", () => {
    const p = product([{ qid: "a", layer_type: "timetext", x: 1 }, { qid: "b", layer_type: "image", x: 2 }, { qid: "c", layer_type: "image" }]);
    const r = repeatEdits(p, ["b", "a"], 40);
    expect(r.ok).toBe(true);
    const out = applyEdits(p, r.ok ? r.edits : []) as { views: { layers: JsonValue[] }[] };
    expect(out.views[0]!.layers).toEqual([
      { qid: "a_repeat", layer_type: "repeat", count: 2, grid: { dx: 40 }, layers: [{ qid: "a", layer_type: "timetext", x: 1 }, { qid: "b", layer_type: "image", x: 2 }] },
      { qid: "c", layer_type: "image" },
    ]);
  });
  it("nests: a layer inside a repeat, or a repeat, wraps into a repeat; ungrouping a repeat is refused", () => {
    const p = product([{ layer_type: "repeat", qid: "r", count: 2, layers: [{ qid: "t", layer_type: "timetext" }] }]);
    const inner = repeatEdits(p, ["t"], 10);
    expect(inner.ok && (applyEdits(p, inner.edits) as any).views[0].layers[0].layers).toEqual([
      { qid: "t_repeat", layer_type: "repeat", count: 2, grid: { dx: 10 }, layers: [{ qid: "t", layer_type: "timetext" }] },
    ]);
    const outer = repeatEdits(p, ["r"], 10);
    expect(outer.ok && (applyEdits(p, outer.edits) as any).views[0].layers[0]).toMatchObject({ qid: "r_repeat", layer_type: "repeat", layers: [{ qid: "r" }] });
    expect(ungroupEdits(p, "r")).toEqual({ ok: false, reason: "r is a repeat: delete its copies by setting the count or times to one copy" });
  });
  describe("nested repeats (press-layers.md 8.9 Nesting)", () => {
    const hours: JsonValue = { qid: "hours", layer_type: "repeat", times: [{ from: { day: 1, hour: 6 }, every: 6, count: 3, localtime: "utc" }], grid: { columns: 1, dy: 20 },
      copies: [{}, { set: { "t.format": "%H" } }],
      layers: [{ qid: "t", layer_type: "timetext", day: 1, hour: 6, format: "%a %H" }] };
    const days: { [k: string]: JsonValue } = { qid: "days", layer_type: "repeat", times: [{ days: [1, 2, 3], hour: 6, localtime: "utc" }], grid: { dx: 80 }, layers: [hours] };
    it("at most 1000 copies in all: the product of the counts along the nesting, also with the enclosing repeats", () => {
      expect(repeatProblems(days)).toEqual([]);
      const big = { ...days, times: [{ from: { day: 0, hour: 0 }, every: 1, count: 400 }] };
      expect(repeatProblems(big)).toEqual(["1200 copies in all with the nested repeats: at most 1000"]);
      // the inner repeat's form knows the enclosing copies
      expect(repeatProblems(hours, 400)).toEqual(["1200 copies in all with the nested repeats: at most 1000"]);
      expect(repeatProblems(hours, 3)).toEqual([]);
    });
    it("repeat qids clash only under the same chain of enclosing repeats", () => {
      const r = (q: string, layers: JsonValue[] = []) => ({ layer_type: "repeat", qid: q, count: 2, layers });
      expect(repeatQidClashes({ views: [{ layers: [r("a", [r("x")]), r("b", [r("x")]), r("x")] }] })).toEqual([]);
      expect(repeatQidClashes({ views: [{ layers: [r("a", [r("x"), { layer_type: "group", layers: [r("x")] }])] }] })).toEqual(["x"]);
    });
    it("an outer copy can set the inner repeat's times and copies, and the inner layers by their qid", () => {
      const paths = repeatSetPaths(days);
      expect(paths).toEqual(expect.arrayContaining(["hours.times.0.from.day", "hours.times.0.every", "hours.grid.dy", "hours.copies.1.set.t.format", "t.format", "t.day", "t.hour"]));
      expect(repeatSetValue(days, "hours.copies.1.set.t.format")).toBe("%H");
      expect(repeatSetValue(days, "hours.times.0.from.hour")).toBe(6);
      expect(repeatSetValue(days, "t.format")).toBe("%a %H");
    });
    it("a new set key: its starting value, or why a copy cannot set it", () => {
      expect(repeatSetStart(days, "t.format")).toEqual({ value: "%a %H" });
      // the inner repeat's copies may be set even when it has none written yet
      expect(repeatSetStart(days, "hours.copies")).toEqual({ value: [{}, { set: { "t.format": "%H" } }] });
      const { copies: _c, ...bare } = hours as { [k: string]: JsonValue };
      const plain: JsonValue = { ...days, layers: [bare] };
      expect(repeatSetStart(plain, "hours.copies")).toEqual({ value: [] });
      // times and count exclude each other
      expect(repeatSetStart(days, "hours.count")).toEqual({ problem: "hours makes its copies over times: set hours.times instead" });
      const counted = { ...days, layers: [{ qid: "hours", layer_type: "repeat", count: 2, layers: [] }] } as JsonValue;
      expect(repeatSetStart(counted, "hours.count")).toEqual({ value: 2 });
      expect(repeatSetStart(counted, "hours.times")).toEqual({ problem: "hours makes a number of copies: set hours.count instead" });
      // a set never holds layers: the copies would no longer be one layer edited once
      expect(repeatSetStart(days, "hours.layers")).toEqual({ problem: "A copy cannot replace layers (hours.layers): change the inner layers' settings instead" });
      const grouped = { qid: "r", layer_type: "repeat", count: 2, layers: [{ qid: "g", layer_type: "group", layers: [{ qid: "t", layer_type: "timetext" }] }] } as JsonValue;
      expect(repeatSetStart(grouped, "g.layers.0")).toEqual({ problem: "A copy cannot replace layers (g.layers.0): change the inner layers' settings instead" });
      expect(repeatSetStart(days, "t.nope")).toEqual({ problem: "No inner layer has t.nope: give <inner qid>.<path> of a value written in it" });
    });
  });
  it("the first time of the inner layers seeds the times of a count repeat", () => {
    expect(firstInnerTime([{ qid: "i", layer_type: "image" }, { qid: "m", layer_type: "weathermap", at: { day: 2, hour: 6, localtime: "utc" } }])).toEqual({ day: 2, hour: 6, localtime: "utc" });
    expect(firstInnerTime([{ qid: "g", layer_type: "group", layers: [{ qid: "t", layer_type: "timetext", day: 1, hour: 15 }] }])).toEqual({ day: 1, hour: 15 });
    expect(firstInnerTime([{ qid: "i", layer_type: "image" }])).toBeUndefined();
    const r = { layer_type: "repeat", qid: "r", count: 3, layers: [{ qid: "t", layer_type: "timetext", day: 1, hour: 15 }] };
    const out = applyEdits({ r }, timesFromCountEdits(["r"], r)) as { r: JsonValue };
    expect(out.r).toEqual({ layer_type: "repeat", qid: "r", times: [{ from: { day: 1, hour: 15 }, every: 24, count: 3 }], layers: r.layers });
  });
});
