import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PreviewBasemapsDto, PreviewOptionsDto, SmartmetStatusDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Fetched } from "../src/api";

const getJson = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<unknown>>>();
const getBlob = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<Blob>>>();
vi.mock("../src/api", async (orig) => ({
  ...(await orig<typeof import("../src/api")>()),
  getJson: (p: string, q?: Record<string, string>) => getJson(p, q),
  getBlob: (p: string, q?: Record<string, string>) => getBlob(p, q),
}));
const { PreviewPanel, PLAY_MS } = await import("../src/components/PreviewPanel");
const { HelpProvider } = await import("../src/help/Help");

const P = "wms/customers/fmi/products/a.json";
const T1 = "2008-08-05T12:00:00Z", T2 = "2008-08-05T15:00:00Z", T3 = "2008-08-05T18:00:00Z", T4 = "2008-08-05T21:00:00Z";
const options: PreviewOptionsDto = { listed: true, times: [T1, T2, T3, T4], defaultTime: T1, sizeControls: true, stages: [1, 2, 3, 4], area: [0, 6000000, 3000000, 9000000] };
const basemaps: PreviewBasemapsDto = {
  styles: [{ style: "meteo-light", title: "Meteo light", base: "basemap:osm:meteo-light", labels: "basemap:osm-labels:meteo-light" }],
  layers: [{ name: "basemap:osm:meteo-light" }, { name: "basemap:osm-labels:meteo-light" }, { name: "fmi:land", title: "Land" }],
};
const server: SmartmetStatusDto = { mode: "external", state: "ready", url: "http://127.0.0.1:8080" };
const ok = <T,>(value: T): Fetched<T> => ({ ok: true, value });
const STORE = "smartmet-layer-editor.display";

for (const k of ["createObjectURL", "revokeObjectURL"] as const) {
  if (!(k in URL)) Object.defineProperty(URL, k, { value: () => undefined, writable: true, configurable: true });
}
beforeEach(() => {
  localStorage.clear();
  getJson.mockReset(); getBlob.mockReset();
  getJson.mockImplementation(async (p) => (p === "/api/preview/options" ? ok(options) : p === "/api/preview/basemaps" ? ok(basemaps) : ok({})));
  getBlob.mockImplementation(async () => ok(new Blob(["x"], { type: "image/png" })));
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:x");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const calls = (path: string) => getBlob.mock.calls.filter(([p]) => p === path);
const layerOf = (which: string) => document.querySelector(`.display-map .display-${which}`);

async function panel() {
  render(<PreviewPanel product={P} root="wms" refresh={{ seq: 0, slow: false }} server={server} />);
  await act(async () => {});
}

describe("WMS preview: Display mode", () => {
  it("switches between Image and Display; Display draws the layer between the default OSM background and its labels", async () => {
    await panel();
    expect(screen.getByRole("img", { name: "Map preview" })).toBeTruthy();
    const images = calls("/api/preview/map").length;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Display" })); });
    expect(screen.getByRole("button", { name: "Display" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("application", { name: "Display map" })).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Map preview" })).toBeNull();
    // the Image view's own controls are gone
    expect(screen.queryByRole("button", { name: "SVG" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Before" })).toBeNull();
    expect((screen.getByLabelText("Background") as HTMLSelectElement).value).toBe("basemap:osm:meteo-light");
    expect((screen.getByLabelText("Foreground") as HTMLSelectElement).value).toBe("basemap:osm-labels:meteo-light");
    expect(layerOf("background")).not.toBeNull();
    expect(layerOf("layer")).not.toBeNull();
    expect(layerOf("foreground")).not.toBeNull();
    // no single image any more: only tiles
    expect(calls("/api/preview/map").slice(images).every(([, q]) => q!.width === "512" && q!.bbox !== undefined)).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Image" })); });
    expect(screen.getByRole("img", { name: "Map preview" })).toBeTruthy();
    expect(screen.queryByRole("application", { name: "Display map" })).toBeNull();
  });

  it("opacity 0 takes a layer off the map; (none) too; the choices are kept per server", async () => {
    await panel();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Display" })); });
    await act(async () => { fireEvent.change(screen.getByLabelText("Foreground opacity"), { target: { value: "0" } }); });
    expect(layerOf("foreground")).toBeNull();
    expect(layerOf("background")).not.toBeNull();
    await act(async () => { fireEvent.change(screen.getByLabelText("Layer opacity"), { target: { value: "0" } }); });
    expect(layerOf("layer")).toBeNull();
    await act(async () => { fireEvent.change(screen.getByLabelText("Layer opacity"), { target: { value: "60" } }); });
    expect(layerOf("layer")).not.toBeNull();
    await act(async () => { fireEvent.change(screen.getByLabelText("Background"), { target: { value: "fmi:land" } }); });
    expect(layerOf("background")).not.toBeNull();
    await act(async () => { fireEvent.change(screen.getByLabelText("Background"), { target: { value: "" } }); });
    expect(layerOf("background")).toBeNull();
    const kept = JSON.parse(localStorage.getItem(STORE)!)[server.url!];
    expect(kept).toEqual({ mode: "display", background: "", opacity: { background: 1, layer: 0.6, foreground: 0 } });

    // a new preview of the same server opens as it was left
    cleanup();
    await panel();
    expect(screen.getByRole("button", { name: "Display" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByLabelText("Background") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Foreground opacity") as HTMLInputElement).value).toBe("0");
    expect(layerOf("foreground")).toBeNull();
  });

  it("tiles: 512 px preview maps of each tile's box for the time shown and the next two (preloaded); basemap tiles of the chosen layer", async () => {
    const w = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const h = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    try {
      localStorage.setItem(STORE, JSON.stringify({ [server.url!]: { mode: "display" } }));
      await panel();
      await act(async () => {});
      const tiles = calls("/api/preview/map").map(([, q]) => q!);
      expect(tiles.length).toBeGreaterThan(0);
      expect(tiles.every((q) => q.width === "512" && q.height === "512" && q.product === P && q.format === "png" && /^-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+$/.test(q.bbox!))).toBe(true);
      expect(new Set(tiles.map((q) => q.time))).toEqual(new Set([T1, T2, T3]));
      const bases = calls("/api/preview/basemap").map(([, q]) => q!.layer);
      expect(new Set(bases)).toEqual(new Set(["basemap:osm:meteo-light", "basemap:osm-labels:meteo-light"]));
      // the next time: one more is preloaded, the ones loaded stay
      getBlob.mockClear();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Next time" })); });
      expect(new Set(calls("/api/preview/map").map(([, q]) => q!.time))).toEqual(new Set([T4]));
    } finally {
      w.mockRestore(); h.mockRestore();
    }
  });

  it("playback steps on only once the frame shown has all its tiles", async () => {
    const w = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const h = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    try {
      localStorage.setItem(STORE, JSON.stringify({ [server.url!]: { mode: "display", background: "", foreground: "" } }));
      await panel();
      await act(async () => {});
      const time = () => (screen.getByLabelText("Time") as HTMLSelectElement).value;
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Play" })); });
      await act(async () => { await new Promise((r) => setTimeout(r, PLAY_MS + 200)); });
      expect(time()).toBe(T1); // no tile has arrived
      // the tiles arrive (jsdom loads no images: their load events are sent by hand)
      await act(async () => {
        for (const img of document.querySelectorAll<HTMLImageElement>(".display-map .display-layer img")) img.onload?.(new Event("load"));
      });
      await act(async () => { await new Promise((r) => setTimeout(r, PLAY_MS + 200)); });
      expect(time()).toBe(T2);
    } finally {
      w.mockRestore(); h.mockRestore();
    }
  });

  it("? shows the Display help while the Display map is shown", async () => {
    localStorage.setItem(STORE, JSON.stringify({ [server.url!]: { mode: "display" } }));
    render(<HelpProvider><PreviewPanel product={P} root="wms" refresh={{ seq: 0, slow: false }} server={server} /></HelpProvider>);
    await act(async () => {});
    fireEvent.keyDown(document.body, { key: "?" });
    expect(screen.getByRole("dialog").querySelector("h3")!.textContent).toBe("Display preview");
    expect(screen.getByRole("dialog").textContent).toContain("0 takes that layer off the map");
  });
});
