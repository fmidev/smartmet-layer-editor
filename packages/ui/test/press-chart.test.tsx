import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@smartmet-layer-editor/core";
import type { PressBlocksDto } from "@smartmet-layer-editor/server/dto";

const postMock = vi.fn();
const getTextMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), getText: (...a: unknown[]) => getTextMock(...a), api: (...a: unknown[]) => apiMock(...a) }));
const { ChartForm } = await import("../src/components/PressChart");
const { PressView } = await import("../src/components/PressView");

const BLOCKS: PressBlocksDto = {
  customer: "press", areas: [], shapes: [], isobands: [], superblocks: [], symbolSets: [],
  tableStylesheet: { value: "table.css", file: "dali/customers/press/layers/table.css", exists: false, canCreate: true },
};
const P = ["views", 0, "layers", 1];
const S = [...P, "series"];
const type = (label: string, value: string) => { const el = screen.getByLabelText(label); fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => { postMock.mockReset(); getTextMock.mockReset(); apiMock.mockReset(); localStorage.setItem("slayer.press.mode", "advanced"); });
afterEach(cleanup);

const obsMax = { type: "line", producer: "opendata_daily", parameter: "MaximumTemperature", class: "tmax" };
const chart = {
  qid: "c", layer_type: "chart", x: 8, y: 34, width: 244, height: 110,
  location: { name: "Helsinki Kaisaniemi", longitude: 24.9446, latitude: 60.1752, fmisid: 100971 },
  period: { from: { day: -30 }, to: { day: -1 } },
  series: [obsMax],
};
const product = { defs: { styles: { ".tmax": { stroke: "#d62728", "stroke-width": "1.6" } } }, views: [{ qid: "page", layers: [{ qid: "bg" }, chart] }] };

describe("chart form", () => {
  it("place and station", () => {
    const onEdit = vi.fn();
    const { rerender } = render(<ChartForm obj={chart} path={P} root={product} onEdit={onEdit} />);
    type("Station fmisid", "101932");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "location", "fmisid"], value: 101932 }], "Station 101932");
    type("Latitude", "91");
    expect(screen.getByRole("alert").textContent).toMatch(/±90/);
    type("Station fmisid", "");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "location", "fmisid"] }], "No station");
    // an observation series without a station: the form says what the server would refuse
    rerender(<ChartForm obj={{ ...chart, location: { name: "H", longitude: 25, latitude: 60 } }} path={P} root={product} onEdit={onEdit} />);
    expect(screen.getByText("An observation series needs the station (fmisid)")).toBeTruthy();
  });

  it("period choices, slots and the days of its own", () => {
    const onEdit = vi.fn();
    const { rerender } = render(<ChartForm obj={chart} path={P} root={product} onEdit={onEdit} />);
    expect((screen.getByLabelText("Period") as HTMLSelectElement).value).toBe("30");
    pick("Period", "60");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "period"], value: { from: { day: -60 }, to: { day: -1 } } }], "The last 60 days");
    // monthly slots give every series an aggregate
    pick("Period", "year");
    expect(onEdit).toHaveBeenLastCalledWith([
      { op: "set", path: [...P, "period"], value: { from: { month_start: true, months: -11 }, to: { day: -1 }, step: "month" } },
      { op: "set", path: [...S, 0, "aggregate"], value: { function: "mean", allow_missing: true } }], "The last 12 months, by month");
    pick("Slots", "month");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "period", "step"], value: "month" },
      { op: "set", path: [...S, 0, "aggregate"], value: { function: "mean", allow_missing: true } }], "A slot per month");
    type("From day", "-10");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "period", "from"], value: { day: -10 } }], "From day -10");
    type("To months", "13");
    expect(screen.getByRole("alert").textContent).toMatch(/±12/);
    rerender(<ChartForm obj={{ ...chart, period: { from: { day: -10 }, to: { day: -1 } } }} path={P} root={product} onEdit={onEdit} />);
    expect((screen.getByLabelText("Period") as HTMLSelectElement).value).toBe("");
    // the default period starts from the month start
    rerender(<ChartForm obj={{ ...chart, period: undefined as unknown as JsonValue }} path={P} root={product} onEdit={onEdit} />);
    expect((screen.getByLabelText("Period") as HTMLSelectElement).value).toBe("month");
    fireEvent.click(screen.getByLabelText("From the month start"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "period"], value: { from: {} } }], "From the day");
  });

  it("series: add with a colour, change, colour, remove", () => {
    const onEdit = vi.fn();
    render(<ChartForm obj={chart} path={P} root={product} onEdit={onEdit} />);
    expect((screen.getByLabelText("Colour of series 1") as HTMLInputElement).value).toBe("#d62728");
    pick("New series", "obs_tmin");
    fireEvent.click(screen.getByRole("button", { name: "Add series" }));
    expect(onEdit).toHaveBeenLastCalledWith([
      { op: "insert", path: S, index: 1, value: { type: "line", producer: "opendata_daily", parameter: "MinimumTemperature", class: "tmin" } },
      { op: "set", path: ["defs", "styles", ".tmin"], value: { stroke: "#1f77b4", "stroke-width": "1.5" } }], "Add observed lowest temperature");
    // a second tmax gets a class of its own
    pick("New series", "obs_tmax");
    fireEvent.click(screen.getByRole("button", { name: "Add series" }));
    expect(onEdit.mock.lastCall![0][0]).toMatchObject({ value: { class: "tmax_2" } });
    pick("Type of series 1", "bar");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...S, 0, "type"], value: "bar" },
      { op: "set", path: ["defs", "styles", ".tmax"], value: { stroke: "none", "stroke-width": "1.6", fill: "#d62728" } }], "Series 1: bar");
    fireEvent.change(screen.getByLabelText("Colour of series 1"), { target: { value: "#ff0000" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: ["defs", "styles", ".tmax"], value: { stroke: "#ff0000", "stroke-width": "1.6" } }], "Series 1: colour #ff0000");
    type("Parameter of series 1", "MinimumTemperature");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...S, 0, "parameter"], value: "MinimumTemperature" }], "Series 1: MinimumTemperature");
    type("Producer of series 1", "");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...S, 0, "producer"] }], "Series 1: the chart's data");
    type("Dash of series 1", "2, 1");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...S, 0, "dash"], value: [2, 1] }], "Series 1: dashed");
    fireEvent.click(screen.getByLabelText("Remove series 1"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...S, 0] }], "Remove series 1");
  });

  it("series without a class or styles: the colour makes both", () => {
    const onEdit = vi.fn();
    const plain = { ...chart, series: [{ type: "line", parameter: "Temperature" }] };
    render(<ChartForm obj={plain} path={P} root={{ views: [] }} onEdit={onEdit} />);
    fireEvent.change(screen.getByLabelText("Colour of series 1"), { target: { value: "#00ff00" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...S, 0, "class"], value: "series_2" },
      { op: "set", path: ["defs"], value: { styles: { ".series_2": { stroke: "#00ff00", "stroke-width": "1.5" } } } }], "Series 1: colour #00ff00");
  });

  it("a forecast series: hour, aggregate over hours, missing days; bars: width and shift", () => {
    const onEdit = vi.fn();
    const fc = { type: "bar", parameter: "Precipitation1h", class: "rain" };
    const { rerender } = render(<ChartForm obj={{ ...chart, series: [fc] }} path={P} root={product} onEdit={onEdit} />);
    type("Hour of series 1", "6");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...S, 0, "hour"], value: 6 }], "Series 1: hour 6");
    pick("Aggregate of series 1", "sum");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...S, 0, "aggregate"], value: { function: "sum", hours: [0, 23], allow_missing: true } }], "Series 1: sum");
    type("Width of series 1", "0.4");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...S, 0, "width"], value: 0.4 }], "Series 1: width 0.4");
    type("Offset of series 1", "2");
    expect(screen.getByRole("alert").textContent).toMatch(/-1 and 1/);
    const agg = { ...fc, aggregate: { function: "sum", hours: [0, 23], allow_missing: true } };
    rerender(<ChartForm obj={{ ...chart, series: [agg] }} path={P} root={product} onEdit={onEdit} />);
    type("Hours of series 1", "8, 19");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...S, 0, "aggregate"], value: { function: "sum", hours: [8, 19], allow_missing: true } }], "Series 1: hours 8-19");
    fireEvent.click(screen.getByLabelText("Skip missing days of series 1"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...S, 0, "aggregate"], value: { function: "sum", hours: [0, 23] } }], "Series 1: keep missing days");
  });

  it("axes, grid and title", () => {
    const onEdit = vi.fn();
    const { rerender } = render(<ChartForm obj={chart} path={P} root={product} onEdit={onEdit} />);
    type("Date format", "%-d.%-m.");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "x_axis"], value: { format: "%-d.%-m." } }], "Dates as %-d.%-m.");
    type("Values at most", "2");
    expect(screen.getByRole("alert").textContent).toMatch(/At least 3/);
    fireEvent.click(screen.getByLabelText("Grid lines"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "grid"], value: { class: "grid" } }], "Grid lines");
    pick("Title", "date");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "title"], value: { format: "%~B %Y", range_format: "%~B" } }], "Title from the dates");
    rerender(<ChartForm obj={{ ...chart, title: { text: "Lämpötila", dy: -2 } }} path={P} root={product} onEdit={onEdit} />);
    type("Title text", "Sää");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "title", "text"], value: "Sää" }], "Title text");
    pick("Title", "date");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "title"], value: { dy: -2, format: "%~B %Y", range_format: "%~B" } }], "Title from the dates");
  });

  it("with a stylesheet the colours are there, not in the product", () => {
    render(<ChartForm obj={{ ...chart, css: "press/chart.css" }} path={P} root={product} onEdit={vi.fn()} />);
    expect(screen.queryByLabelText("Colour of series 1")).toBeNull();
    expect(screen.getByText("class tmax")).toBeTruthy();
  });
});

describe("press view", () => {
  it("a selected chart shows its form above all its settings", async () => {
    getTextMock.mockResolvedValue({ ok: true, value: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><g data-qid="c"><polyline/></g></g></svg>' });
    apiMock.mockResolvedValue(BLOCKS);
    render(<PressView file="dali/customers/press/products/p.json" hash="h0" root={product} refresh={0} notify={vi.fn()} onSaved={() => Promise.resolve()} />);
    await act(async () => {});
    const el = screen.getByLabelText("Page").querySelector('[data-qid="c"]')!;
    fireEvent.pointerDown(el, { button: 0 }); fireEvent.pointerUp(el);
    expect(screen.getByRole("region", { name: "Chart" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Series list" })).toBeTruthy();
    expect(screen.getByText("All settings")).toBeTruthy();
  });
});
