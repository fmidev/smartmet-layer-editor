import { describe, expect, it } from "vitest";
import {
  applyJsonEdits, convertEntry, entryForm, firstInnerTime, formatRepeatTime, moveKind, pressTree, repeatCopies, repeatEdits, repeatProblems, repeatQidClashes,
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
    expect(repeatProblems({ layer_type: "repeat", qid: "r", times: [strip], layers: [{ layer_type: "repeat", qid: "x" }] })).toEqual(["A repeat inside a repeat is not allowed"]);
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
    expect(repeatSetPaths(r)).toEqual(["map.contours.0.isobands", "day.format", "day.attributes.fill"]);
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
  it("refuses a repeat inside a repeat, and ungrouping a repeat", () => {
    const p = product([{ layer_type: "repeat", qid: "r", count: 2, layers: [{ qid: "t", layer_type: "timetext" }] }]);
    expect(repeatEdits(p, ["t"], 10)).toEqual({ ok: false, reason: "t is inside the repeat r: a repeat cannot hold another" });
    expect(repeatEdits(p, ["r"], 10)).toEqual({ ok: false, reason: "r is a repeat already" });
    expect(ungroupEdits(p, "r")).toEqual({ ok: false, reason: "r is a repeat: delete its copies by setting the count or times to one copy" });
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
