import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Fetched } from "../src/api";

const getJson = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<unknown>>>();
const getBlob = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<Blob>>>();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  getJson: (p: string, q?: Record<string, string>) => getJson(p, q), getBlob: (p: string, q?: Record<string, string>) => getBlob(p, q) }));
const { CompareView, diffPixels } = await import("../src/components/CompareView");
for (const k of ["createObjectURL", "revokeObjectURL"] as const) {
  if (!(k in URL)) Object.defineProperty(URL, k, { value: () => undefined, writable: true, configurable: true });
}
vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:remote");
afterEach(() => { cleanup(); getJson.mockReset(); getBlob.mockReset(); });

const props = { params: { product: "p.json", time: "T2", format: "png" }, bbox: "0,0,10,10", width: 800, height: 600, localUrl: "blob:local", host: "prod:8080", times: ["T1", "T2", "T3"], time: "T2" };

describe("the comparison with another server", () => {
  it("the difference counts and marks pixels beyond the threshold", () => {
    const a = new Uint8ClampedArray([0, 0, 0, 255, 10, 10, 10, 255]);
    const b = new Uint8ClampedArray([0, 0, 5, 255, 200, 10, 10, 255]);
    const out = new Uint8ClampedArray(8);
    expect(diffPixels(a, b, out)).toBe(1);
    expect([...out.slice(4)]).toEqual([230, 0, 200, 255]);
  });

  it("renders the same view on the comparison server beside this server's", async () => {
    getJson.mockResolvedValue({ ok: true, value: { listed: true, times: ["T2", "T3"], sizeControls: true, stages: [4] } });
    getBlob.mockResolvedValue({ ok: true, value: new Blob(["x"]) });
    render(<CompareView {...props} onTime={() => {}} />);
    await act(async () => {});
    expect(getBlob).toHaveBeenCalledWith("/api/preview/map", { product: "p.json", time: "T2", format: "png", bbox: "0,0,10,10", width: "800", height: "600", server: "compare" });
    expect(getJson).toHaveBeenCalledWith("/api/preview/options", { product: "p.json", server: "compare" });
    expect(screen.getByAltText("The map of prod:8080").getAttribute("src")).toBe("blob:remote");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("a time the other server lacks: the latest common time is offered; an error is shown", async () => {
    getJson.mockResolvedValue({ ok: true, value: { listed: true, times: ["T1", "T3", "T9"], sizeControls: true, stages: [4] } });
    getBlob.mockResolvedValue({ ok: false, status: 502, body: { error: "server", text: "No data available" } });
    const onTime = vi.fn();
    render(<CompareView {...props} onTime={onTime} />);
    await act(async () => {});
    expect(screen.getByRole("status").textContent).toContain("prod:8080 does not list T2: 2 times are on both servers.");
    fireEvent.click(screen.getByRole("button", { name: "Latest common time" }));
    expect(onTime).toHaveBeenCalledWith("T3");
    expect(screen.getByRole("alert").textContent).toBe("No data available");
  });
});
