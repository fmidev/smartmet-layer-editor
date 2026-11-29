import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PreviewCapabilitiesDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Fetched } from "../src/api";

const getJson = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<unknown>>>();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), getJson: (p: string, q?: Record<string, string>) => getJson(p, q) }));
const { CapabilitiesView } = await import("../src/components/CapabilitiesView");
afterEach(() => { cleanup(); getJson.mockReset(); });

const dto: PreviewCapabilitiesDto = {
  listed: true,
  product: { title: "Temperature", keywords: ["t"], hidden: false },
  layer: { name: "fmi:t", title: "Temperature", keywords: ["t"], queryable: true, crs: ["EPSG:3857", "EPSG:4326"], geographic: [-10, 30, 40, 70],
    dimensions: [{ name: "time", units: "ISO8601", count: 2, first: "2008-08-05T00:00:00Z", last: "2008-08-05T06:00:00Z" }],
    styles: [{ name: "default", title: "Colours", legend: { width: 200, height: 50 } }] },
  checks: [{ level: "warning", text: "No abstract: catalogues and clients have nothing to describe the layer with. Set abstract in the product." }],
};

describe("the Capabilities tab", () => {
  it("shows the checks, the advertised layer, its dimensions and styles", async () => {
    getJson.mockResolvedValue({ ok: true, value: dto });
    render(<CapabilitiesView product="p.json" tick={0} paused={false} />);
    expect((await screen.findByRole("list", { name: "Checks of the capabilities" })).textContent).toContain("Warning: No abstract");
    expect(getJson).toHaveBeenCalledWith("/api/preview/capabilities", { product: "p.json" });
    expect(screen.getByRole("table", { name: "Dimensions" }).textContent).toContain("2008-08-05T06:00:00Z");
    expect(screen.getByRole("table", { name: "Styles" }).textContent).toContain("200 × 50");
    expect((screen.getByLabelText("Title") as HTMLInputElement).disabled).toBe(true);
  });

  it("the product's title, abstract and keywords saved on leaving the field; an emptied one removed", async () => {
    getJson.mockResolvedValue({ ok: true, value: dto });
    const onSet = vi.fn(async () => {});
    render(<CapabilitiesView product="p.json" tick={0} paused={false} meta={{ onSet }} />);
    const abstract = await screen.findByLabelText("Abstract");
    fireEvent.change(abstract, { target: { value: " 2 m temperature " } });
    fireEvent.blur(abstract);
    expect(onSet).toHaveBeenCalledWith("abstract", "2 m temperature");
    const kw = screen.getByLabelText("Keywords");
    fireEvent.change(kw, { target: { value: "t, forecast," } });
    fireEvent.blur(kw);
    expect(onSet).toHaveBeenCalledWith("keyword", ["t", "forecast"]);
    const title = screen.getByLabelText("Title");
    fireEvent.change(title, { target: { value: "" } });
    fireEvent.blur(title);
    expect(onSet).toHaveBeenCalledWith("title", undefined);
    fireEvent.blur(screen.getByLabelText("Keywords"));
    expect(onSet).toHaveBeenCalledTimes(3);
  });

  it("an unlisted layer: the note", async () => {
    getJson.mockResolvedValue({ ok: true, value: { listed: false, note: "New layers appear later", product: { hidden: false }, checks: [] } });
    render(<CapabilitiesView product="p.json" tick={0} paused={false} />);
    expect((await screen.findByRole("status")).textContent).toBe("New layers appear later");
  });
});
