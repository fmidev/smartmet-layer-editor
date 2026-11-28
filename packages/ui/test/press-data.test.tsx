import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@smartmet-layer-editor/core";

const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api: (...a: unknown[]) => apiMock(...a) }));
const { DataSources, ProducerUsers } = await import("../src/components/PressData");

const product: JsonValue = { producer: "pal_skandinavia", views: [{ qid: "page", layers: [
  { qid: "map", layer_type: "weathermap" },
  { qid: "snow", layer_type: "group", condition: { data: { producer: "kriging_suomi_snow", require: "time" } }, layers: [] },
  { qid: "obs", layer_type: "table", producer: "opendata" },
] }] };
const LIST = { available: true, producers: [
  { name: "pal_skandinavia", aliases: ["pal"], files: 1 }, { name: "kriging_suomi_snow", aliases: [], files: 0 },
] };
const onPick = vi.fn();
beforeEach(() => { localStorage.clear(); apiMock.mockReset(); onPick.mockReset(); apiMock.mockResolvedValue(LIST); });
afterEach(cleanup);

describe("data sources of a product", () => {
  it("each producer: data or not, and the layers using it; folded, the heading counting those without data", async () => {
    render(<DataSources root={product} onPick={onPick} />);
    await act(async () => {});
    expect(apiMock).toHaveBeenCalledWith("/api/smartmet/producers");
    const fold = screen.getByText(/Data sources/).closest("details")!;
    expect(fold.querySelector("summary")!.textContent).toBe("Data sources (3, 1 without data)");
    expect(fold.open).toBe(false);
    const row = (p: string) => screen.getByRole("row", { name: new RegExp(`^${p}`) });
    expect(within(row("kriging_suomi_snow")).getByText("no data")).toBeTruthy();
    expect(within(row("pal_skandinavia")).getByText("data")).toBeTruthy();
    expect(within(row("opendata")).getByText(/not in the querydata list/)).toBeTruthy();
    fireEvent.click(within(row("kriging_suomi_snow")).getByRole("button", { name: "snow" }));
    expect(onPick).toHaveBeenCalledWith("snow");
  });

  it("all with data: folded; a server that does not list them says why", async () => {
    render(<DataSources root={{ producer: "pal_skandinavia", views: [] }} onPick={onPick} />);
    await act(async () => {});
    expect(screen.getByText(/Data sources \(1\)/).closest("details")!.open).toBe(false);
    cleanup();
    apiMock.mockResolvedValue({ available: false, reason: "The server does not list its producers (403)" });
    render(<DataSources root={product} onPick={onPick} />);
    await act(async () => {});
    expect(screen.getByText(/does not list its producers/)).toBeTruthy();
  });

  it("the producer the page fails for is marked without data, even when the server does not list it", async () => {
    apiMock.mockResolvedValue({ available: true, producers: [{ name: "pal_skandinavia", aliases: [], files: 1 }] });
    render(<DataSources root={product} failing="kriging_suomi_snow" onPick={onPick} />);
    await act(async () => {});
    expect(screen.getByText(/Data sources/).closest("details")!.querySelector("summary")!.textContent).toBe("Data sources (3, 1 without data)");
    expect(within(screen.getByRole("row", { name: /^kriging_suomi_snow/ })).getByText("no data: the page fails for it")).toBeTruthy();
  });

  it("a page failing for a producer names the layers that use it", () => {
    render(<ProducerUsers root={product} problem="Repository get: No data available for producer 'kriging_suomi_snow'!" onPick={onPick} />);
    expect(screen.getByText(/kriging_suomi_snow is used by/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "snow" }));
    expect(onPick).toHaveBeenCalledWith("snow");
  });
});
