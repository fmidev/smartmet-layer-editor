import { describe, expect, it } from "vitest";
import { CHART_PERIODS, chartPeriodId, chartProblems, isObservationProducer, monthlyAggregate, parseDash, seriesColour, seriesStyle, unusedClass } from "../src/index.js";

describe("press chart form values", () => {
  it("knows the period choices, also with defaults left out", () => {
    expect(chartPeriodId({ from: "month_start", to: { day: 0 } })).toBe("month");
    expect(chartPeriodId({})).toBe("month");
    expect(chartPeriodId({ from: { day: -30 }, to: { day: -1 } })).toBe("30");
    expect(chartPeriodId({ from: { day: -30, months: 0 }, to: { day: -1 }, step: "day" })).toBe("30");
    expect(chartPeriodId({ from: { month_start: true, months: -11 }, to: { day: -1 }, step: "month" })).toBe("year");
    expect(chartPeriodId({ from: { day: -10 }, to: { day: -1 } })).toBe("");
    expect(CHART_PERIODS.every((p) => chartPeriodId(p.period) === p.id)).toBe(true);
  });

  it("observation series and their problems", () => {
    expect(isObservationProducer("opendata_daily")).toBe(true);
    expect(isObservationProducer("ecmwf_eurooppa_pinta")).toBe(false);
    expect(isObservationProducer(undefined)).toBe(false);
    const obs = { type: "line", producer: "opendata_daily", parameter: "MaximumTemperature" };
    expect(chartProblems({ location: { name: "H" }, series: [obs] })).toEqual(["An observation series needs the station (fmisid)"]);
    expect(chartProblems({ location: { fmisid: 100971 }, series: [obs] })).toEqual([]);
    expect(chartProblems({ producer: "daily", location: {}, series: [{ type: "bar", parameter: "rrday" }] })).toEqual(["An observation series needs the station (fmisid)"]);
    expect(chartProblems({ series: [] })).toEqual(["Add a series: a chart needs at least one"]);
    expect(chartProblems({ location: { fmisid: 1 }, period: { step: "month" }, series: [obs] })).toEqual(["Monthly slots need an aggregate in every series"]);
  });

  it("gives series a monthly aggregate", () => {
    expect(monthlyAggregate({ type: "bar", producer: "opendata_daily", parameter: "rrmon" })).toEqual({ function: "sum", allow_missing: true });
    expect(monthlyAggregate({ type: "line", parameter: "Temperature" })).toEqual({ function: "mean", hours: [0, 23], allow_missing: true });
    expect(monthlyAggregate({ type: "line", aggregate: { function: "max" } })).toBeUndefined();
  });

  it("classes, colours and dashes", () => {
    expect(unusedClass([{ class: "tmax" }, {}], "tmax")).toBe("tmax_2");
    expect(unusedClass([{}], "series")).toBe("series_2");
    expect(unusedClass(undefined, "rain")).toBe("rain");
    const styles = { ".tmax": { stroke: "#ff0000" }, ".rain": { fill: "#00ff00" } };
    expect(seriesColour(styles, "tmax", "line")).toBe("#ff0000");
    expect(seriesColour(styles, "rain", "bar")).toBe("#00ff00");
    expect(seriesColour(styles, "rain", "line")).toBeUndefined();
    expect(seriesStyle("bar", "#123456")).toEqual({ fill: "#123456", stroke: "none" });
    expect(seriesStyle("line", "#123456", { stroke: "#000", "stroke-width": "2" })).toEqual({ stroke: "#123456", "stroke-width": "2" });
    expect(seriesStyle("bar", "#123456", { stroke: "#123456", "stroke-width": "2" })).toEqual({ fill: "#123456", stroke: "none", "stroke-width": "2" });
    expect(seriesStyle("reference", "#123456", { fill: "#123456", stroke: "none" })).toEqual({ stroke: "#123456", "stroke-width": "1" });
    expect(parseDash("2, 1")).toEqual({ value: [2, 1] });
    expect(parseDash("")).toEqual({ value: undefined });
    expect(parseDash("2 -1")).toEqual({ problem: "Numbers 0 or more, e.g. 2, 1" });
  });
});
