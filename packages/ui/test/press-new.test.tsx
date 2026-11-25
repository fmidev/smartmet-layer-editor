import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TreeDto } from "@smartmet-layer-editor/server/dto";
import { parseJsonDoc } from "@smartmet-layer-editor/core";

const postMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), api: (...a: unknown[]) => apiMock(...a) }));
const { PressNewProduct } = await import("../src/components/PressNewProduct");

const TPL = "dali/customers/press/products/tpl/weather.json";
const tree: TreeDto = { checkout: "/c", roots: [{ root: "dali", resources: [], customers: [
  { name: "fmi", products: [], layerFiles: [] },
  { name: "press", layerFiles: [], products: [{ file: TPL, name: "tpl/weather" }, { file: "dali/customers/press/products/old.json", name: "old" }] },
] }] };
const TEMPLATES = { customer: "press", templates: [{ file: TPL, hash: "h", name: "tpl/weather", title: "Weather page", description: "Front page weather", fieldCount: 3 }] };

let templates: unknown = TEMPLATES;
beforeEach(() => {
  postMock.mockReset(); apiMock.mockReset(); templates = TEMPLATES;
  apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/templates" ? templates
    : { file: TPL, kind: "json", hash: "h", issues: [], text: '{\n "title": "T",\n "template": { "title": "Weather page", "fields": [] },\n "views": []\n}\n' }));
  postMock.mockResolvedValue({ status: 200, body: { files: [], undoId: "u" } });
  window.location.hash = "";
});
afterEach(cleanup);

const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("new press product", () => {
  it("from a template: copies its text with a new title and template.from, opens the customiser", async () => {
    render(<PressNewProduct tree={tree} customer="press" />);
    await act(async () => {});
    expect(apiMock).toHaveBeenCalledWith("/api/press/templates", { customer: "press" });
    expect((screen.getByRole("radio", { name: /Weather page/ }) as HTMLInputElement).checked).toBe(true);
    fill("Folder", "tpl");
    fill("File name", "monday");
    fill("Title", "Monday");
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await act(async () => {});
    const body = postMock.mock.calls[0]![1];
    expect(body).toMatchObject({ label: "New press product monday", edits: [{ file: "dali/customers/press/products/tpl/monday.json", baseHash: "",
      json: [{ op: "set", path: ["title"], value: "Monday" }, { op: "set", path: ["template", "from"], value: TPL }] }] });
    expect(body.edits[0].create).toContain("Weather page");
    expect(window.location.hash).toBe(`#/product/${encodeURIComponent("dali/customers/press/products/tpl/monday.json")}?mode=customise`);
  });

  it("a blank page of the chosen size, opened in the Press view", async () => {
    templates = { customer: "press", templates: [] };
    render(<PressNewProduct tree={tree} customer="press" />);
    await act(async () => {});
    expect(screen.getByText(/has no templates yet/)).toBeTruthy();
    fill("File name", "a5");
    fill("Title", "Small");
    fill("Page", "A5");
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await act(async () => {});
    const e = postMock.mock.calls[0]![1].edits[0];
    expect(e).toMatchObject({ file: "dali/customers/press/products/a5.json", baseHash: "", json: [] });
    expect(parseJsonDoc(e.create).value).toMatchObject({ title: "Small", language: "fi", press: { page: { width: 148, height: 210, unit: "mm", bleed: 3, crop_marks: true } } });
    expect(window.location.hash).toContain("mode=press");
  });

  it("refuses a bad or taken name and a missing title, without saving", async () => {
    render(<PressNewProduct tree={tree} customer="press" />);
    await act(async () => {});
    fill("File name", "old");
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await act(async () => {});
    expect(screen.getByText(/A product of this name exists/)).toBeTruthy();
    expect(screen.getByText(/Enter a title/)).toBeTruthy();
    fill("File name", "a.b");
    expect(screen.getByText(/Use letters, digits/)).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it("shows the server's refusal", async () => {
    postMock.mockResolvedValue({ status: 422, body: { error: "refused", file: "x", reason: "The file exists" } });
    render(<PressNewProduct tree={tree} customer="press" />);
    await act(async () => {});
    fill("File name", "new");
    fill("Title", "New");
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toContain("The file exists");
    expect(window.location.hash).toBe("");
  });
});
