import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Fetched } from "../src/api";

const getJson = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<unknown>>>();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), getJson: (p: string, q?: Record<string, string>) => getJson(p, q) }));
const { FeatureInfo, infoRows, MAX_SERIES, seriesTimes } = await import("../src/components/FeatureInfo");
afterEach(() => { cleanup(); getJson.mockReset(); });

describe("GetFeatureInfo at a point", () => {
  it("the answer as rows: the place first, then the features, nested ones as a.b", () => {
    expect(infoRows({ features: { T: 1.23456, wind: { speed: 3 } }, time: "20080805T120000", location: "Nybro", extra: "x" })).toEqual([
      ["Time", "20080805T120000"], ["Location", "Nybro"], ["T", "1.235"], ["wind.speed", "3"], ["extra", "x"],
    ]);
    expect(infoRows("text")).toEqual([["Answer", JSON.stringify("text")]]);
  });

  it("the times of a series: from the one shown on, the last ones near the end, at most MAX_SERIES", () => {
    const ts = Array.from({ length: 100 }, (_, k) => `t${k}`);
    expect(seriesTimes(ts, "t10")).toEqual(ts.slice(10, 10 + MAX_SERIES));
    expect(seriesTimes(ts, "t90")).toEqual(ts.slice(100 - MAX_SERIES));
    expect(seriesTimes(["a", "b"], "x")).toEqual(["a", "b"]);
  });

  it("asks the point at the time shown, and Over time at each time", async () => {
    getJson.mockImplementation(async (_p, q) => ({ ok: true, value: { info: { time: q!.time, features: { T: q!.time === "b" ? 2 : 1 } } } }));
    render(<FeatureInfo params={{ product: "p.json" }} bbox="0,0,10,10" width={800} height={600} point={{ i: 1, j: 2 }} time="a" times={["a", "b", "c"]} onClose={() => {}} />);
    await act(async () => {});
    expect(getJson).toHaveBeenCalledWith("/api/preview/featureinfo", { product: "p.json", bbox: "0,0,10,10", width: "800", height: "600", i: "1", j: "2", time: "a" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Over time" })); });
    const t = screen.getByRole("table", { name: "Values over time" }).textContent;
    expect(t).toBe("TimeTa1b2c1");
  });

  it("a server error is shown", async () => {
    getJson.mockResolvedValue({ ok: false, status: 502, body: { error: "server", text: "FORMAT-option has not been defined" } });
    render(<FeatureInfo params={{ product: "p.json" }} bbox="0,0,10,10" width={8} height={6} point={{ i: 1, j: 2 }} time="" times={[]} onClose={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toBe("FORMAT-option has not been defined");
  });
});
