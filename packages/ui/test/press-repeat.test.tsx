import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@smartmet-layer-editor/core";
import { RepeatForm } from "../src/components/PressRepeat";

type Obj = { [k: string]: JsonValue };
const P = ["views", 0, "layers", 2];
afterEach(cleanup);

const typeIn = (label: string, text: string) => {
  const el = screen.getByLabelText(label);
  fireEvent.change(el, { target: { value: text } });
  fireEvent.keyDown(el, { key: "Enter" });
};

const grid: Obj = {
  qid: "fi_repeat", layer_type: "repeat", x: 8, y: 152,
  times: [{ days: [1, 4, 3, 2], hour: 12, localtime: "utc" }],
  grid: { columns: 2, dx: 70, dy: 113 },
  copies: [{}, { set: { "map.contours.0.isobands": "json:isobands/b.json" } }],
  layers: [
    { qid: "map", layer_type: "weathermap", at: { day: 1, hour: 12, localtime: "utc" }, contours: [{ isobands: "json:isobands/a.json" }] },
    { qid: "day", layer_type: "timetext", day: 1, format: "%A" },
  ],
};

describe("repeat form", () => {
  it("shows each times entry, the zone, the grid and the copies with their times and positions", () => {
    render(<RepeatForm obj={grid} path={P} onEdit={vi.fn()} />);
    expect((screen.getByLabelText("Entry 1 form") as HTMLSelectElement).value).toBe("days");
    expect((screen.getByLabelText("Entry 1 days") as HTMLInputElement).value).toBe("1, 4, 3, 2");
    expect((screen.getByLabelText("Hours in") as HTMLSelectElement).value).toBe("utc");
    expect((screen.getByLabelText("Grid columns") as HTMLInputElement).value).toBe("2");
    const rows = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell").slice(0, 2).map((c) => c.textContent));
    expect(rows).toEqual([["1", "day 1 12:00"], ["2", "day 4 12:00"], ["3", "day 3 12:00"], ["4", "day 2 12:00"]]);
    expect((screen.getByLabelText("Copy 2 map.contours.0.isobands") as HTMLInputElement).value).toBe("json:isobands/b.json");
  });

  it("edits a times entry, changes its form, adds and removes entries", () => {
    const onEdit = vi.fn();
    render(<RepeatForm obj={grid} path={P} onEdit={onEdit} />);
    typeIn("Entry 1 days", "1, 2, 3");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "times", 0], value: { days: [1, 2, 3], hour: 12, localtime: "utc" } }], "Times entry 1: days 1, 2, 3");
    fireEvent.change(screen.getByLabelText("Entry 1 form"), { target: { value: "every" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "times", 0], value: { from: { day: 1, hour: 12 }, every: 24, count: 2, localtime: "utc" } }], "Times entry 1: every N hours");
    fireEvent.click(screen.getByRole("button", { name: "Add times" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "insert", path: [...P, "times"], index: 1, value: { day: 3, hour: 12, localtime: "utc" } }], "Add times");
    fireEvent.click(screen.getByRole("button", { name: "Remove times entry 1" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "times", 0] }], "Remove times entry 1");
    typeIn("Entry 1 hour", "24");
    expect(screen.getByRole("alert").textContent).toMatch(/0…23/);
  });

  it("the stepped form: from, every and count", () => {
    const onEdit = vi.fn();
    render(<RepeatForm obj={{ ...grid, times: [{ from: { day: 1, hour: 14 }, every: 8, count: 4 }] }} path={P} onEdit={onEdit} />);
    expect(screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[1]!.textContent)).toEqual(["day 1 14:00", "day 1 22:00", "day 2 06:00", "day 2 14:00"]);
    typeIn("Entry 1 every", "12");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "times", 0], value: { from: { day: 1, hour: 14 }, every: 12, count: 4 } }], "Times entry 1: every 12");
    typeIn("Entry 1 hour", "6");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "times", 0], value: { from: { day: 1, hour: 6 }, every: 8, count: 4 } }], "Times entry 1: hour 6");
  });

  it("one zone for all entries", () => {
    const onEdit = vi.fn();
    render(<RepeatForm obj={grid} path={P} onEdit={onEdit} />);
    fireEvent.change(screen.getByLabelText("Hours in"), { target: { value: "product" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "times", 0], value: { days: [1, 4, 3, 2], hour: 12 } }], "Hours in local time");
  });

  it("the grid: a value sets it, empty removes it", () => {
    const onEdit = vi.fn();
    render(<RepeatForm obj={grid} path={P} onEdit={onEdit} />);
    typeIn("Grid dx", "69.5");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "grid", "dx"], value: 69.5 }], "Grid dx 69.5");
    typeIn("Grid columns", "");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "grid", "columns"] }], "Grid columns: default");
    typeIn("Grid columns", "0");
    expect(screen.getByRole("alert").textContent).toMatch(/from 1/);
  });

  it("a copy's own x or y; empty returns it to the grid; trailing empty copies are dropped", () => {
    const onEdit = vi.fn();
    render(<RepeatForm obj={grid} path={P} onEdit={onEdit} />);
    typeIn("Copy 4 y", "120");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "copies"], value: [{}, { set: { "map.contours.0.isobands": "json:isobands/b.json" } }, {}, { y: 120 }] }], "Copy 4 y 120");
    cleanup();
    render(<RepeatForm obj={{ ...grid, copies: [{ x: 3 }] }} path={P} onEdit={onEdit} />);
    typeIn("Copy 1 x", "");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "copies"] }], "Copy 1 x: grid");
  });

  it("set: adds a key with the template's value, edits it as JSON or text, removes it", () => {
    const onEdit = vi.fn();
    render(<RepeatForm obj={grid} path={P} onEdit={onEdit} />);
    expect(Array.from(document.querySelectorAll("datalist option")).map((o) => o.getAttribute("value"))).toContain("day.format");
    typeIn("Copy 3: setting to change", "day.format");
    fireEvent.click(screen.getAllByRole("button", { name: "Set" })[2]!);
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "copies"], value: [{}, { set: { "map.contours.0.isobands": "json:isobands/b.json" } }, { set: { "day.format": "%A" } }] }], "Copy 3: set day.format");
    typeIn("Copy 1: setting to change", "day.nope");
    fireEvent.click(screen.getAllByRole("button", { name: "Set" })[0]!);
    expect(screen.getByRole("alert").textContent).toMatch(/No inner layer has day.nope/);
    typeIn("Copy 2 map.contours.0.isobands", "json:isobands/c.json");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "copies"], value: [{}, { set: { "map.contours.0.isobands": "json:isobands/c.json" } }] }], "Copy 2: map.contours.0.isobands");
    fireEvent.click(screen.getByRole("button", { name: "Copy 2: remove map.contours.0.isobands" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "copies"] }], "Copy 2: map.contours.0.isobands as written");
  });

  it("switches between copies over times and a number of copies", () => {
    const onEdit = vi.fn();
    render(<RepeatForm obj={grid} path={P} onEdit={onEdit} />);
    fireEvent.click(screen.getByLabelText(/a number of copies/));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "times"] }, { op: "set", path: [...P, "count"], value: 4 }], "Copies by count");
    cleanup();
    const counted: Obj = { ...grid, count: 3 };
    delete counted.times;
    render(<RepeatForm obj={counted} path={P} onEdit={onEdit} />);
    expect(screen.queryByText("Time")).toBeNull();
    fireEvent.click(screen.getByLabelText(/one per time/));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "count"] }, { op: "set", path: [...P, "times"], value: [{ from: { day: 1, hour: 12 }, every: 24, count: 3, localtime: "utc" }] }], "Copies over times");
  });

  it("names the problems the server would refuse", () => {
    render(<RepeatForm obj={{ ...grid, count: 2 }} path={P} onEdit={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toBe("Times and count together: remove one");
  });
  it("warns when the product has another repeat of the same qid", () => {
    render(<RepeatForm obj={grid} path={P} onEdit={vi.fn()} qidTaken />);
    expect(screen.getByRole("alert").textContent).toBe("Another repeat has the qid fi_repeat: the server refuses the product");
  });
  it("set: a time key the server writes into every copy starts from its normalised value", () => {
    const onEdit = vi.fn();
    render(<RepeatForm obj={grid} path={P} onEdit={onEdit} />);
    expect(Array.from(document.querySelectorAll("datalist option")).map((o) => o.getAttribute("value"))).toContain("day.hour");
    typeIn("Copy 3: setting to change", "day.hour");
    fireEvent.click(screen.getAllByRole("button", { name: "Set" })[2]!);
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "copies"], value: [{}, { set: { "map.contours.0.isobands": "json:isobands/b.json" } }, { set: { "day.hour": 12 } }] }], "Copy 3: set day.hour");
  });
  it("set: refuses a key holding layers", () => {
    const onEdit = vi.fn();
    const grouped: Obj = { ...grid, layers: [{ qid: "g", layer_type: "group", layers: [{ qid: "day", layer_type: "timetext", day: 1 }] }] };
    render(<RepeatForm obj={grouped} path={P} onEdit={onEdit} />);
    typeIn("Copy 2: setting to change", "g.layers");
    fireEvent.click(screen.getAllByRole("button", { name: "Set" })[1]!);
    expect(screen.getByRole("alert").textContent).toMatch(/A copy cannot replace layers \(g\.layers\)/);
    expect(onEdit).not.toHaveBeenCalled();
  });
  it("an inner repeat counts the copies of the enclosing repeats against the limit of 1000", () => {
    const inner: Obj = { qid: "hours", layer_type: "repeat", count: 3, layers: [{ qid: "t", layer_type: "timetext" }] };
    render(<RepeatForm obj={inner} path={P} onEdit={vi.fn()} outer={400} />);
    expect(screen.getByRole("alert").textContent).toBe("1200 copies in all with the nested repeats: at most 1000");
  });
});
