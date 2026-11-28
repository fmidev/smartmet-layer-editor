import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@smartmet-layer-editor/core";
import type { PressBlocksDto } from "@smartmet-layer-editor/server/dto";

const postMock = vi.fn();
const getTextMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), getText: (...a: unknown[]) => getTextMock(...a), api: (...a: unknown[]) => apiMock(...a) }));
const { DataRow, FontRow, TableForm } = await import("../src/components/PressTable");
const { PressView } = await import("../src/components/PressView");

const BLOCKS: PressBlocksDto = {
  customer: "press", areas: [], shapes: [], isobands: [], superblocks: [],
  tableStylesheet: { value: "table.css", file: "dali/customers/press/layers/table.css", exists: false, canCreate: true },
  symbolSets: [{ set: "fmi_classic", file: "f", parameter: "WeatherSymbol3", values: { "1": "1", "2": "2" }, scale: 0.15 }, { set: "empty", file: "e", problem: "has no values" }],
};
const P = ["views", 0, "layers", 1];
const type = (label: string, value: string) => { const el = screen.getByLabelText(label); fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };

beforeEach(() => { postMock.mockReset(); getTextMock.mockReset(); apiMock.mockReset(); localStorage.setItem("slayer.press.mode", "advanced"); });
afterEach(cleanup);

const table = {
  qid: "t", layer_type: "table", x: 10, y: 20,
  locations: [{ name: "Helsinki", longitude: 24.94, latitude: 60.17 }],
  times: { days: [0, 1, 2], hour: 12 },
  geometry: { row_height: 14, column_width: 36, header_column_width: 60, header_row_height: 14 },
  column_header: { format: "%a", dx: 18, dy: 10 },
  cells: [{ type: "number", parameter: "Temperature", dx: 18, dy: 10, format: { precision: 0, plus: "always" } }],
};

describe("table form", () => {
  it("days, hours and local time", () => {
    const onEdit = vi.fn();
    const { rerender } = render(<TableForm obj={table} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    expect((screen.getByLabelText("Days") as HTMLInputElement).value).toBe("0, 1, 2");
    type("Table data", "press_suomi_obs");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "producer"], value: "press_suomi_obs" }], "Data press_suomi_obs");
    type("Days", "0 1 2 3");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "times", "days"], value: [0, 1, 2, 3] }], "Days 0, 1, 2, 3");
    type("Days", "x");
    expect(screen.getByRole("alert").textContent).toMatch(/x is not a whole number/);
    type("Hour", "24");
    expect(screen.getAllByRole("alert").at(-1)!.textContent).toMatch(/0-23/);
    type("Hour", "18");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "times", "hour"], value: 18 }], "Hour 18");
    fireEvent.click(screen.getByRole("button", { name: "An hour per column" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "times", "hour"] }, { op: "set", path: [...P, "times", "hours"], value: [12, 12, 12] }], "An hour per column");
    fireEvent.change(screen.getByLabelText("Local time"), { target: { value: "station" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "times", "localtime"], value: "station" }], "Local time station");

    // with hours: a new day count keeps the hours as long; hours of the wrong length are refused
    const hours = { ...table, times: { days: [0, 1], hours: [6, 18] } };
    rerender(<TableForm obj={hours} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    type("Days", "0, 1, 2");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "times", "days"], value: [0, 1, 2] }, { op: "set", path: [...P, "times", "hours"], value: [6, 18, 18] }], "Days 0, 1, 2");
    type("Hours", "6");
    expect(screen.getAllByRole("alert").at(-1)!.textContent).toMatch(/One hour per day \(2\)/);
    fireEvent.click(screen.getByRole("button", { name: "Same hour every day" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "times", "hours"] }, { op: "set", path: [...P, "times", "hour"], value: 6 }], "Same hour every day");
  });

  it("layout, headers, stripes and lines", () => {
    const onEdit = vi.fn();
    render(<TableForm obj={table} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    type("Column width", "40");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "geometry", "column_width"], value: 40 }], "Column width 40");
    type("Row height", "0");
    expect(screen.getByRole("alert").textContent).toMatch(/more than 0/);
    type("Name column", "");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "geometry", "header_column_width"] }], "Name column: none");
    fireEvent.click(screen.getByLabelText("Times as rows"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "geometry", "transpose"], value: true }], "Times as rows");
    fireEvent.click(screen.getByLabelText("Show town names"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "row_header"], value: { draw: false } }], "Hide the town names");
    type("Time format", "%a %-d.%-m.");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "column_header", "format"], value: "%a %-d.%-m." }], "Times as %a %-d.%-m.");
    type("Stripe every", "2");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "stripes"], value: { every: 2 } }], "Stripe every 2 rows");
    fireEvent.click(screen.getByLabelText("Lines between rows"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "grid"], value: { horizontal: true } }], "Lines between rows");
  });

  it("stripes and lines: the stylesheet that colours them is created or used", () => {
    const onEdit = vi.fn(), onCreate = vi.fn();
    const lined = { ...table, grid: { vertical: true, class: "gridline" } };
    const { rerender } = render(<TableForm obj={lined} path={P} blocks={BLOCKS} onEdit={onEdit} onCreate={onCreate} />);
    fireEvent.click(screen.getByLabelText("Lines between rows"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "grid", "horizontal"], value: true }], "Lines between rows");
    fireEvent.click(screen.getByRole("button", { name: "Create table.css" }));
    expect(onCreate).toHaveBeenCalledWith("dali/customers/press/layers/table.css", expect.stringContaining(".gridline {"), [{ op: "set", path: [...P, "css"], value: "table.css" }], "Create table.css");
    rerender(<TableForm obj={lined} path={P} blocks={{ ...BLOCKS, tableStylesheet: { ...BLOCKS.tableStylesheet, exists: true } }} onEdit={onEdit} onCreate={onCreate} />);
    fireEvent.click(screen.getByRole("button", { name: "Use table.css" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "css"], value: "table.css" }], "Use table.css");
    // lines turned on without a class get theirs with the stylesheet
    rerender(<TableForm obj={{ ...table, grid: { horizontal: true } }} path={P} blocks={BLOCKS} onEdit={onEdit} onCreate={onCreate} />);
    fireEvent.click(screen.getByRole("button", { name: "Create table.css" }));
    expect(onCreate).toHaveBeenLastCalledWith(expect.any(String), expect.any(String),
      [{ op: "set", path: [...P, "css"], value: "table.css" }, { op: "set", path: [...P, "grid", "class"], value: "gridline" }], "Create table.css");
    rerender(<TableForm obj={{ ...lined, css: "table.css" }} path={P} blocks={BLOCKS} onEdit={onEdit} onCreate={onCreate} />);
    expect(screen.queryByRole("button", { name: /table\.css/ })).toBeNull();
  });

  it("towns: the last one stays", () => {
    const onEdit = vi.fn();
    render(<TableForm obj={table} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    expect((screen.getByRole("button", { name: "Remove town 1" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("New town name"), { target: { value: "Oulu" } });
    fireEvent.change(screen.getByLabelText("New town longitude"), { target: { value: "25.47" } });
    fireEvent.change(screen.getByLabelText("New town latitude"), { target: { value: "65.01" } });
    fireEvent.click(screen.getByRole("button", { name: "Add town" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "insert", path: [...P, "locations"], index: 1, value: { name: "Oulu", longitude: 25.47, latitude: 65.01 } }], "Add the town Oulu");
  });

  it("cells: edit, add a number, a symbol of a set and a text, remove", () => {
    const onEdit = vi.fn();
    render(<TableForm obj={table} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    type("Decimals of cell 1", "1");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "cells", 0, "format", "precision"], value: 1 }], "Cell 1: 1 decimals");
    type("dy of cell 1", "11");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "cells", 0, "dy"], value: 11 }], "Cell 1: dy 11");
    fireEvent.change(screen.getByLabelText("New cell parameter"), { target: { value: "WindSpeedMS" } });
    fireEvent.click(screen.getByRole("button", { name: "Add cell" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "insert", path: [...P, "cells"], index: 1, value: { type: "number", parameter: "WindSpeedMS", dx: 18, dy: 10.1, format: { precision: 0 } } }], "Add a number cell");
    fireEvent.change(screen.getByLabelText("New cell type"), { target: { value: "symbol" } });
    expect(screen.queryByRole("option", { name: "empty" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add cell" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "insert", path: [...P, "cells"], index: 1, value: { type: "symbol", parameter: "WeatherSymbol3", dx: 18, dy: 7,
      symbols: [{ value: 1, symbol: "fmi_classic/1" }, { value: 2, symbol: "fmi_classic/2" }], scale: 0.15 } }], "Add a symbol cell");
    fireEvent.change(screen.getByLabelText("New cell type"), { target: { value: "constant" } });
    fireEvent.change(screen.getByLabelText("New cell text"), { target: { value: "°C" } });
    fireEvent.click(screen.getByRole("button", { name: "Add cell" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "insert", path: [...P, "cells"], index: 1, value: { type: "constant", text: "°C", dx: 2, dy: 10.1 } }], "Add a text cell");
    fireEvent.click(screen.getByRole("button", { name: "Remove cell 1" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "cells", 0] }], "Remove cell 1");
  });
});

describe("font control", () => {
  it("the text colour is the fill of the layer attributes", () => {
    const onEdit = vi.fn();
    render(<FontRow obj={{ qid: "x", attributes: { "font-size": "10px" } }} path={P} onEdit={onEdit} />);
    fireEvent.change(screen.getByLabelText("Text colour"), { target: { value: "#e4002b" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "attributes", "fill"], value: "#e4002b" }], "Text colour #e4002b");
  });

  it("the data of an extreme value: a producer of its own; empty removes it", () => {
    const onEdit = vi.fn();
    const { rerender } = render(<DataRow obj={{ qid: "x" }} path={P} onEdit={onEdit} label="Extreme data" />);
    expect(screen.getByText("the product's data")).toBeTruthy();
    type("Extreme data", "press_suomi_obs");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "producer"], value: "press_suomi_obs" }], "Data press_suomi_obs");
    rerender(<DataRow obj={{ qid: "x", producer: "press_suomi_obs" }} path={P} onEdit={onEdit} label="Extreme data" />);
    type("Extreme data", "");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "producer"] }], "Data: the product's");
  });

  it("a cell factor: number, symbol and text cells; never 0", () => {
    const onEdit = vi.fn();
    render(<TableForm obj={{ ...table, cells: [{ type: "number", parameter: "WindSpeedMS", dx: 18, dy: 10 }, { type: "name", dx: 2, dy: 10 }] }} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    expect(screen.queryByLabelText("Factor of cell 2")).toBeNull();
    type("Factor of cell 1", "1.944");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "cells", 0, "factor"], value: 1.944 }], "Cell 1: factor 1.944");
    type("Factor of cell 1", "0");
    expect(screen.getByRole("alert").textContent).toMatch(/other than 0/);
  });

  it("family, size, bold and italic are the layer attributes", () => {
    const onEdit = vi.fn();
    const tb = { qid: "tx", layer_type: "textblock", attributes: { "font-family": "Roboto", "font-size": "10px" } };
    const { rerender } = render(<FontRow obj={tb} path={P} onEdit={onEdit} />);
    expect((screen.getByLabelText("Font size") as HTMLInputElement).value).toBe("10");
    type("Font size", "14");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "attributes", "font-size"], value: "14px" }], "Font size 14px");
    type("Font size", "1em");
    expect(screen.getByRole("alert").textContent).toMatch(/10, 10px or 8pt/);
    type("Font size", "");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "attributes", "font-size"] }], "Default font size");
    fireEvent.click(screen.getByLabelText("Bold"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "attributes", "font-weight"], value: "bold" }], "Bold");
    type("Font family", "DejaVu Sans");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "attributes", "font-family"], value: "DejaVu Sans" }], "Font DejaVu Sans");

    // no attributes yet: the first key makes them; the last key removed drops them
    rerender(<FontRow obj={{ qid: "tx", layer_type: "timetext" }} path={P} onEdit={onEdit} defaultSize="10px" />);
    expect(screen.getByText("default 10px")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Italic"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "attributes"], value: { "font-style": "italic" } }], "Italic");
    rerender(<FontRow obj={{ qid: "tx", attributes: { "font-style": "italic" } }} path={P} onEdit={onEdit} />);
    fireEvent.click(screen.getByLabelText("Italic"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "attributes"] }], "Not italic");
  });
});

describe("press view", () => {
  const select = async (product: JsonValue, svg: string, qid: string) => {
    getTextMock.mockResolvedValue({ ok: true, value: svg });
    apiMock.mockResolvedValue(BLOCKS);
    render(<PressView file="dali/customers/press/products/p.json" hash="h0" root={product} refresh={0} notify={vi.fn()} onSaved={() => Promise.resolve()} />);
    await act(async () => {});
    const el = screen.getByLabelText("Page").querySelector(`[data-qid="${qid}"]`)!;
    fireEvent.pointerDown(el, { button: 0 }); fireEvent.pointerUp(el);
  };
  it("a selected table shows its form above all its settings", async () => {
    await select({ views: [{ qid: "page", layers: [table] }] },
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><g data-qid="t"><text>1</text></g></g></svg>', "t");
    expect(screen.getByRole("region", { name: "Table" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Font" })).toBeTruthy();
    expect(screen.getByText("All settings")).toBeTruthy();
  });
  it("a selected text block shows the font above its settings", async () => {
    await select({ views: [{ qid: "page", layers: [{ qid: "tx", layer_type: "textblock", x: 0, y: 10, width: 50, text: { fi: "Teksti" } }] }] },
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><g data-qid="tx"><text>Teksti</text></g></g></svg>', "tx");
    expect(screen.getByRole("region", { name: "Text" })).toBeTruthy();
    expect(screen.getByText("default 10px")).toBeTruthy();
  });
});
