import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Fetched } from "../src/api";

const getBlob = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<Blob>>>();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), getBlob: (p: string, q?: Record<string, string>) => getBlob(p, q) }));
const { ZoomStrip } = await import("../src/components/ZoomStrip");

for (const k of ["createObjectURL", "revokeObjectURL"] as const) {
  if (!(k in URL)) Object.defineProperty(URL, k, { value: () => undefined, writable: true, configurable: true });
}
let n = 0;
vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:${++n}`);
afterEach(() => { cleanup(); getBlob.mockReset(); });

const bbox: [number, number, number, number] = [0, 0, 800_000, 600_000];
const props = { params: { product: "p.json", time: "T" }, bbox, width: 800, height: 600, currentUrl: "blob:view" };

describe("the zoom levels strip", () => {
  it("renders the four other scales at the view's size and shows the view's own image in the middle", async () => {
    getBlob.mockResolvedValue({ ok: true, value: new Blob(["x"]) });
    render(<ZoomStrip {...props} rows={[]} onView={() => {}} />);
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(5));
    expect(getBlob).toHaveBeenCalledTimes(4);
    expect(getBlob.mock.calls[0]![1]).toEqual({ product: "p.json", time: "T", bbox: "-1200000,-900000,2000000,1500000", width: "800", height: "600", format: "png" });
    expect(screen.getByAltText("The map at 1.0 km per pixel").getAttribute("src")).toBe("blob:view");
    expect(screen.getByText("No layer has minresolution or maxresolution: every layer is drawn at every scale. Click a cell to hide a layer at that zoom level.")).toBeTruthy();
  });

  it("a click on an image goes to that scale", async () => {
    getBlob.mockResolvedValue({ ok: true, value: new Blob(["x"]) });
    const onView = vi.fn();
    render(<ZoomStrip {...props} rows={[]} onView={onView} />);
    fireEvent.click(await screen.findByAltText("The map at 4.0 km per pixel"));
    expect(onView).toHaveBeenCalledWith([-1_200_000, -900_000, 2_000_000, 1_500_000]);
  });

  it("each layer drawn or hidden per scale; a click moves the limit, a gap is refused, an included layer is read-only", async () => {
    getBlob.mockResolvedValue({ ok: true, value: new Blob(["x"]) });
    const onLimits = vi.fn();
    render(<ZoomStrip {...props} onView={() => {}} onLimits={onLimits} rows={[
      { key: "a", title: "temperature", min: 0.7 },
      { key: "b", title: "coast", readOnly: "Included from another file: edit it there" },
    ]} />);
    expect(screen.getByLabelText("temperature at 0.50 km/px: hidden").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByLabelText("temperature at 1.0 km/px: drawn").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByLabelText("temperature at 0.50 km/px: hidden"));
    expect(onLimits).toHaveBeenCalledWith("a", { min: 0.35 });
    fireEvent.click(screen.getByLabelText("temperature at 2.0 km/px: drawn"));
    expect(screen.getByRole("status").textContent).toMatch(/one range of zoom levels/);
    expect(onLimits).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText("coast at 1.0 km/px: drawn") as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(getBlob).toHaveBeenCalledTimes(4));
  });
});

describe("the layers of the strip", () => {
  it("the drawn layers of the outline, nested ones too, without the definitions of defs", async () => {
    const { flatLayers } = await import("../src/components/ProductView");
    const node = (path: (string | number)[], children: unknown[] = [], kind = "layer") => ({ kind, path, children, inFile: true, source: { file: "p" } });
    const outline = [node(["defs", "layers", 0]), node(["views", 0], [node(["views", 0, "layers", 0], [node(["views", 0, "layers", 0, "layers", 0])])], "view")];
    expect(flatLayers(outline as never).map((n) => n.path.join("/"))).toEqual(["views/0/layers/0", "views/0/layers/0/layers/0"]);
  });
});
