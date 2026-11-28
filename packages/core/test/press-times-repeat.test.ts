import { describe, expect, it } from "vitest";
import { applyJsonEdits, sideBySideTimes, timesToRepeatEdits, type JsonValue } from "../src/index.js";

const towns = [{ name: "Iisalmi", longitude: 27.2, latitude: 63.55, place: { x: 0, y: 0 } }];
const map = (times: JsonValue[]): JsonValue => ({ layer_type: "weathermap", qid: "m", producer: "p", towns, items: [{ type: "name" }], times });
const product = (times: JsonValue[]): JsonValue => ({ views: [{ qid: "page", layers: [{ qid: "g", layer_type: "group", x: 57, y: 56, layers: [map(times)] }] }] });
const T: JsonValue[] = [
  { at: { day: 1, hour: 12, localtime: "utc" } },
  { at: { day: 1, hour: 20, localtime: "utc" }, dx: 113 },
  { at: { day: 2, hour: 4, localtime: "utc" }, dx: 226 },
  { at: { day: 2, hour: 12, localtime: "utc" }, dx: 339 },
];
const apply = (p: JsonValue, edits: unknown) => {
  const r = applyJsonEdits(JSON.stringify(p), edits as never);
  if (!r.ok) throw new Error(r.reason);
  return JSON.parse(r.text) as { views: { layers: { layers: { [k: string]: JsonValue }[] }[] }[] };
};

describe("a weather map drawing its towns at times side by side", () => {
  it("is found by its times with offsets", () => {
    expect(sideBySideTimes(map(T))).toBe(4);
    expect(sideBySideTimes(map([T[0]!]))).toBe(0);
    expect(sideBySideTimes(map([{ at: { day: 1, hour: 12 } }, { at: { day: 2, hour: 12 } }]))).toBe(0);
  });

  it("becomes a repeat: one copy per time, the offsets its grid, the map inside at the first time", () => {
    const r = timesToRepeatEdits(product(T), "m");
    if (!r.ok) throw new Error(r.reason);
    const rep = apply(product(T), r.edits).views[0]!.layers[0]!.layers[0]!;
    expect(rep).toEqual({ qid: "m_times", layer_type: "repeat",
      times: [{ day: 1, hour: 12, localtime: "utc" }, { day: 1, hour: 20, localtime: "utc" }, { day: 2, hour: 4, localtime: "utc" }, { day: 2, hour: 12, localtime: "utc" }],
      grid: { dx: 113 },
      layers: [{ layer_type: "weathermap", qid: "m", producer: "p", towns, items: [{ type: "name" }], at: { day: 1, hour: 12, localtime: "utc" } }] });
  });

  it("uneven offsets: each copy its own place", () => {
    const uneven = [T[0]!, { ...T[1]! as object, dx: 100 }, { ...T[2]! as object, dx: 230, dy: 5 }] as JsonValue[];
    const r = timesToRepeatEdits(product(uneven), "m");
    if (!r.ok) throw new Error(r.reason);
    const rep = apply(product(uneven), r.edits).views[0]!.layers[0]!.layers[0]!;
    expect(rep.grid).toBeUndefined();
    expect(rep.copies).toEqual([{}, { x: 100, y: 0 }, { x: 230, y: 5 }]);
  });

  it("refuses a map without such times, and one already inside a repeat", () => {
    expect(timesToRepeatEdits(product([T[0]!]), "m")).toEqual({ ok: false, reason: "m draws its towns at one time only" });
    const inRepeat: JsonValue = { views: [{ qid: "page", layers: [{ qid: "r", layer_type: "repeat", count: 2, layers: [map(T)] }] }] };
    expect(timesToRepeatEdits(inRepeat, "m")).toEqual({ ok: false, reason: "m is inside the repeat r already" });
  });
});
