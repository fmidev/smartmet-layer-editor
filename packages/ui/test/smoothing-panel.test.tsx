import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SmoothingDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const postMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a), post: (...a: unknown[]) => postMock(...a) }));
const { SmoothingPanel } = await import("../src/components/SmoothingPanel");

const P = "wms/customers/fmi/products/t.json";
const L = "wms/customers/fmi/layers/t.json";
const target = { product: P, layer: ["views", 0, "layers", 0] };

const dto = (over: Partial<SmoothingDto> = {}): SmoothingDto => ({
  layerType: "isoband",
  product: P,
  layerSource: { file: L, line: 1 },
  settings: [
    { setting: "smoother", target: { file: L, path: ["smoother"], exists: false } },
    { setting: "sampling", target: { file: L, path: ["sampling"], exists: false } },
    { setting: "subdivide", value: 1, source: { file: L, line: 4 }, target: { file: L, path: ["subdivide"], exists: true } },
    { setting: "subdivide_min_cell_pixels", target: { file: L, path: ["subdivide_min_cell_pixels"], exists: false } },
    { setting: "filter", value: { type: "gaussian", radius: 10, validate: { tries: 2 } }, source: { file: L, line: 5 }, target: { file: L, path: ["filter"], exists: true } },
  ],
  issues: [{ severity: "info", code: "smoothing-no-effect", message: "subdivide 1 does nothing; use 2..10 or 0", file: L, line: 4 }],
  hashes: { [L]: "b".repeat(64) },
  usedBy: { [L]: [{ file: P, name: "t" }] },
  ...over,
});

const flush = () => act(async () => {});
const saved = { status: 200, body: { files: [{ file: L, hash: "d".repeat(64) }], undoId: "u1" } };
beforeEach(() => { postMock.mockReset(); apiMock.mockReset(); postMock.mockResolvedValue(saved); });
afterEach(cleanup);

async function show(d: SmoothingDto = dto()) {
  apiMock.mockResolvedValue(d);
  render(<SmoothingPanel target={target} change={{ seq: 0 }} />);
  await flush();
}
const sent = () => (postMock.mock.calls[0][1] as { edits: { file: string; baseHash: string; json: unknown[] }[] }).edits[0];

describe("smoothing panel", () => {
  it("shows the stages, the current values, where they are written, and the issues", async () => {
    await show();
    expect(apiMock).toHaveBeenCalledWith("/api/smoothing", { product: P, layer: JSON.stringify(target.layer) });
    for (const s of ["1. Grid", "2. Cells", "3. Contours"]) expect(screen.getByRole("region", { name: s })).toBeTruthy();
    expect((screen.getByLabelText("type", { selector: "#smooth-filter-type" }) as HTMLSelectElement).value).toBe("gaussian");
    expect((screen.getByLabelText("radius", { selector: "#smooth-filter-radius" }) as HTMLInputElement).value).toBe("10");
    expect(screen.getByText("object (edit in Raw)")).toBeTruthy(); // validate is an object here
    expect(screen.getByText(/subdivide 1 does nothing/)).toBeTruthy();
    // the method list leaves out values that are accepted but not implemented
    const methods = [...(screen.getByLabelText("method", { selector: "#smooth-smoother-method" }) as HTMLSelectElement).options].map((o) => o.value);
    expect(methods).toContain("box");
    expect(methods).not.toContain("pyramid");
  });

  it("printed style for the parameter: rule 9.8 from the grid cell and the map scale, with its basis", async () => {
    await show(dto({ parameter: "Temperature", producer: "ecmwf_eurooppa_pinta_xh", metresPerPixel: 12760 / 0.8 }));
    expect(screen.getByRole("region", { name: "Printed style" })).toBeTruthy();
    expect((screen.getByLabelText("Grid cell metres") as HTMLInputElement).value).toBe("12760");
    const box = screen.getByRole("button", { name: /Printed style: box R6 P2/ });
    expect(box.textContent).toContain("printed style");
    fireEvent.click(box);
    expect((screen.getByLabelText("method", { selector: "#smooth-smoother-method" }) as HTMLSelectElement).value).toBe("box");
    expect((screen.getByLabelText("radius", { selector: "#smooth-smoother-radius" }) as HTMLInputElement).value).toBe("6");
    // another map scale gives another size; without it, what is missing is said
    fireEvent.change(screen.getByLabelText("Metres per pixel"), { target: { value: "" } });
    expect(screen.queryByRole("button", { name: /Printed style: box/ })).toBeNull();
    expect(screen.getByText(/The metres per pixel of the map is needed/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Printed style: Bezier/ })).toBeTruthy();
  });

  it("no printed-style section for parameters without advice", async () => {
    await show(dto({ parameter: "WindSpeedMS" }));
    expect(screen.queryByRole("region", { name: "Printed style" })).toBeNull();
  });

  it("a preset fills the form; Apply writes the setting into the layer's file", async () => {
    await show();
    const smoother = screen.getByRole("region", { name: "smoother" });
    fireEvent.click(smoother.querySelector("button[title^='Separable box']")!);
    expect((screen.getByLabelText("radius", { selector: "#smooth-smoother-radius" }) as HTMLInputElement).value).toBe("2");
    fireEvent.click(smoother.querySelector("button:not([title])")!); // Apply
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/edit", expect.objectContaining({ label: "Set smoother" }));
    expect(sent()).toEqual({ file: L, baseHash: "b".repeat(64), json: [{ op: "set", path: ["smoother"], value: { method: "box", radius: 2, passes: 3 } }] });
  });

  it("edits an object member by member and keeps members the form does not show", async () => {
    await show();
    fireEvent.change(screen.getByLabelText("type", { selector: "#smooth-filter-type" }), { target: { value: "taubin" } });
    const filter = screen.getByRole("region", { name: "filter" });
    fireEvent.click([...filter.querySelectorAll("button")].find((b) => b.textContent === "Apply")!);
    await flush();
    expect(sent().json).toEqual([{ op: "set", path: ["filter", "type"], value: "taubin" }]);
  });

  it("Remove deletes a setting; a shared file asks first", async () => {
    await show(dto({ usedBy: { [L]: [{ file: P, name: "t" }, { file: "wms/customers/fmi/products/u.json", name: "u" }] } }));
    const sub = screen.getByRole("region", { name: "subdivide" });
    fireEvent.click([...sub.querySelectorAll("button")].find((b) => b.textContent === "Remove")!);
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog", { name: "Shared file" }).textContent).toContain("used by 2 products");
    fireEvent.click(screen.getByText("Change for all"));
    await flush();
    expect(sent().json).toEqual([{ op: "remove", path: ["subdivide"] }]);
  });

  it("a setting set by a variant is read-only", async () => {
    await show(dto({ settings: dto().settings.map((s) => (s.setting === "filter" ? { setting: "filter", value: { type: "gaussian" }, readOnly: "filter is set by the variant; edit it in the variant" } : s)) }));
    const filter = screen.getByRole("region", { name: "filter" });
    expect(filter.textContent).toContain("set by the variant");
    expect([...filter.querySelectorAll("button")].every((b) => b.disabled)).toBe(true);
  });
});
