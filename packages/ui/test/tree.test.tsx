import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { TreeDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Tree } from "../src/components/Tree";
import { formatRoute, parseRoute } from "../src/route";

const P = "wms/customers/fmi/products/";
const tree: TreeDto = {
  checkout: "/x",
  roots: [{
    root: "wms",
    resources: ["wms/resources/a.css"],
    customers: [{
      name: "fmi",
      products: [
        { file: `${P}top.json`, name: "top", errors: 2, warnings: 1 },
        { file: `${P}obs/radar/rain.json`, name: "obs/radar/rain", errors: 0, warnings: 0 },
        { file: `${P}obs/temp.json`, name: "obs/temp" },
      ],
      layerFiles: ["wms/customers/fmi/layers/l1.json"],
    }],
  }],
};

beforeEach(() => { window.location.hash = ""; });
afterEach(cleanup);

describe("Tree", () => {
  it("lists the definition files of gridded producers in a top-level gridding folder", () => {
    render(<Tree tree={{ ...tree, gridding: ["gridding/obs_europe.json"] }} route={{ view: "home" }} />);
    expect(screen.getByText("gridding")).toBeTruthy();
    const link = screen.getByText("obs_europe.json").closest("a")!;
    expect(parseRoute(link.getAttribute("href")!)).toMatchObject({ view: "file", file: "gridding/obs_europe.json" });
  });

  it("nested product directories", () => {
    render(<Tree tree={tree} route={{ view: "home" }} />);
    fireEvent.click(screen.getByText("fmi"));
    fireEvent.click(screen.getByText("products"));
    expect(screen.getByText("obs")).toBeTruthy();
    expect(screen.getByText("top")).toBeTruthy();
    expect(screen.queryByText("rain")).toBeNull();
    fireEvent.click(screen.getByText("obs"));
    fireEvent.click(screen.getByText("radar"));
    expect(screen.getByText("rain")).toBeTruthy();
    expect(screen.getByText("temp")).toBeTruthy();
  });

  it("folders render lazily", () => {
    render(<Tree tree={tree} route={{ view: "home" }} />);
    expect(screen.getByText("fmi")).toBeTruthy();
    expect(screen.queryByText("products")).toBeNull();
    expect(screen.queryByText("top")).toBeNull();
    expect(screen.queryByText("l1")).toBeNull();
    expect(screen.queryByText("a.css")).toBeNull();
  });

  it("badges show counts", () => {
    render(<Tree tree={tree} route={{ view: "product", file: `${P}top.json` }} />);
    expect(screen.getByLabelText("2 errors").textContent).toBe("2");
    expect(screen.getByLabelText("1 warnings").textContent).toBe("1");
    expect(screen.queryAllByLabelText(/errors|warnings/).length).toBe(2);
  });

  it("click routes to product and file", async () => {
    render(<Tree tree={tree} route={{ view: "product", file: `${P}top.json` }} />);
    fireEvent.click(screen.getByText("layers"));
    fireEvent.click(screen.getByText("l1.json"));
    await new Promise((r) => setTimeout(r, 0)); // link navigation is queued
    expect(parseRoute(window.location.hash)).toEqual({ view: "file", file: "wms/customers/fmi/layers/l1.json" });
    fireEvent.click(screen.getByText("top"));
    await new Promise((r) => setTimeout(r, 0));
    expect(window.location.hash).toBe(formatRoute({ view: "product", file: `${P}top.json` }));
  });

  it("items are links to their routes", () => {
    render(<Tree tree={tree} route={{ view: "product", file: `${P}top.json` }} />);
    expect(screen.getByRole("treeitem", { name: /top/ }).tagName).toBe("A");
    expect(screen.getByRole("treeitem", { name: /top/ }).getAttribute("href")).toBe(formatRoute({ view: "product", file: `${P}top.json` }));
    fireEvent.click(screen.getByText("layers"));
    expect(screen.getByText("l1.json").closest("a")!.getAttribute("href")).toBe(formatRoute({ view: "file", file: "wms/customers/fmi/layers/l1.json" }));
  });

  it("current route's item is expanded and highlighted", () => {
    render(<Tree tree={tree} route={{ view: "product", file: `${P}obs/radar/rain.json` }} />);
    expect(screen.getByText("rain").closest("[aria-selected]")?.getAttribute("aria-selected")).toBe("true");
  });
});

describe("Tree refresh", () => {
  it("does not re-open folders the user collapsed when the tree refreshes", () => {
    const route = { view: "product", file: `${P}top.json` } as const;
    const { rerender } = render(<Tree tree={tree} route={route} />);
    fireEvent.click(screen.getByText("products"));
    expect(screen.queryByText("top")).toBeNull();
    rerender(<Tree tree={{ ...tree }} route={route} />);
    expect(screen.queryByText("top")).toBeNull();
  });
});
