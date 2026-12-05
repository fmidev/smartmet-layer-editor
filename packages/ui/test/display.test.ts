import L from "leaflet";
import { describe, expect, it } from "vitest";
import type { PreviewBasemapsDto } from "@smartmet-layer-editor/server/dto";
import { defaultLayers, displayServerKey, HALF_WORLD, loadDisplay, opacities, resolveLayer, saveDisplay, tileBbox } from "../src/preview/display";

/** A Storage in memory; `broken` throws on every access, like a blocked one. */
function memory(broken = false): Storage {
  const m = new Map<string, string>();
  const fail = () => { if (broken) throw new Error("blocked"); };
  return {
    get length() { return m.size; },
    clear: () => { fail(); m.clear(); },
    getItem: (k) => { fail(); return m.get(k) ?? null; },
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => { fail(); m.delete(k); },
    setItem: (k, v) => { fail(); m.set(k, v); },
  };
}

const DTO: PreviewBasemapsDto = {
  styles: [
    { style: "meteo-light", title: "Meteo light", base: "basemap:osm:meteo-light", labels: "basemap:osm-labels:meteo-light" },
    { style: "dark", title: "dark", base: "basemap:osm:dark" },
  ],
  layers: [{ name: "fmi:land" }, { name: "basemap:osm:meteo-light" }],
};

describe("display tiles", () => {
  it("tile boxes: zoom 1 is the world in one 512 px tile, zoom 2 its quarters", () => {
    expect(tileBbox(0, 0, 1)).toEqual([-HALF_WORLD, -HALF_WORLD, HALF_WORLD, HALF_WORLD]);
    expect(tileBbox(1, 0, 2)).toEqual([0, 0, HALF_WORLD, HALF_WORLD]);
    expect(tileBbox(0, 1, 2)).toEqual([-HALF_WORLD, -HALF_WORLD, 0, 0]);
  });

  it("tile boxes agree with Leaflet's own EPSG:3857 pixel grid", () => {
    const crs = L.CRS.EPSG3857;
    for (const [x, y, z] of [[3, 5, 4], [17, 9, 6], [300, 150, 10]] as const) {
      const corner = (px: number, py: number) => crs.project(crs.pointToLatLng(L.point(px * 512, py * 512), z));
      const nw = corner(x, y), se = corner(x + 1, y + 1);
      const b = tileBbox(x, y, z);
      for (const [a, e] of [[b[0], nw.x], [b[3], nw.y], [b[2], se.x], [b[1], se.y]]) expect(a).toBeCloseTo(e, 2);
    }
  });
});

describe("display choices", () => {
  it("defaults: the first OSM style and its labels, else none", () => {
    expect(defaultLayers(DTO)).toEqual({ background: "basemap:osm:meteo-light", foreground: "basemap:osm-labels:meteo-light" });
    expect(defaultLayers({ styles: [{ style: "d", title: "d", base: "basemap:osm:d" }], layers: [] })).toEqual({ background: "basemap:osm:d", foreground: "" });
    expect(defaultLayers({ styles: [], layers: [{ name: "fmi:land" }] })).toEqual({ background: "", foreground: "" });
    expect(defaultLayers(undefined)).toEqual({ background: "", foreground: "" });
  });

  it("a kept choice stays while the server lists it; none stays none; an unlisted one falls back to the default", () => {
    expect(resolveLayer(undefined, DTO, "dflt")).toBe("dflt");
    expect(resolveLayer("", DTO, "dflt")).toBe("");
    expect(resolveLayer("fmi:land", DTO, "dflt")).toBe("fmi:land");
    expect(resolveLayer("basemap:osm-labels:meteo-light", DTO, "dflt")).toBe("basemap:osm-labels:meteo-light");
    expect(resolveLayer("fmi:gone", DTO, "dflt")).toBe("dflt");
    // before the list has arrived the kept choice is used as is
    expect(resolveLayer("fmi:gone", undefined, "")).toBe("fmi:gone");
  });

  it("opacities are filled in and clamped", () => {
    expect(opacities(undefined)).toEqual({ background: 1, layer: 1, foreground: 1 });
    expect(opacities({ layer: 0.5, foreground: 7, background: -1 })).toEqual({ background: 0, layer: 0.5, foreground: 1 });
  });

  it("server keys: the URL of an external server, one key for a managed one", () => {
    expect(displayServerKey({ mode: "external", state: "ready", url: "http://h:8080" })).toBe("http://h:8080");
    expect(displayServerKey({ mode: "managed", state: "ready", url: "http://127.0.0.1:41234" })).toBe("managed");
    expect(displayServerKey(undefined)).toBe("none");
  });
});

describe("display settings in the browser", () => {
  it("are kept per server and merged", () => {
    const s = memory();
    saveDisplay("a", { mode: "display", background: "fmi:land" }, () => s);
    saveDisplay("a", { opacity: { layer: 0.4 } }, () => s);
    saveDisplay("a", { opacity: { foreground: 0 } }, () => s);
    saveDisplay("b", { foreground: "" }, () => s);
    expect(loadDisplay("a", () => s)).toEqual({ mode: "display", background: "fmi:land", opacity: { background: 1, layer: 0.4, foreground: 0 } });
    expect(loadDisplay("b", () => s)).toEqual({ foreground: "" });
    expect(loadDisplay("c", () => s)).toEqual({});
  });

  it("without storage, or with something unreadable in it, the defaults apply and nothing throws", () => {
    const blocked = memory(true);
    expect(() => saveDisplay("a", { mode: "display" }, () => blocked)).not.toThrow();
    expect(loadDisplay("a", () => blocked)).toEqual({});
    const none = () => { throw new Error("SecurityError"); };
    expect(() => saveDisplay("a", { mode: "display" }, none)).not.toThrow();
    expect(loadDisplay("a", none)).toEqual({});
    const junk = memory();
    junk.setItem("smartmet-layer-editor.display", "{not json");
    expect(loadDisplay("a", () => junk)).toEqual({});
    saveDisplay("a", { mode: "image" }, () => junk);
    expect(loadDisplay("a", () => junk)).toEqual({ mode: "image" });
    junk.setItem("smartmet-layer-editor.display", JSON.stringify({ a: { mode: "weird", background: 3 } }));
    expect(loadDisplay("a", () => junk)).toEqual({});
  });
});
