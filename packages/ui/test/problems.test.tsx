import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ProblemsDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatRoute } from "../src/route";

const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api: (...a: unknown[]) => apiMock(...a) }));
const { ProblemsView } = await import("../src/components/ProblemsView");

const p = (name: string, errors: number, warnings: number, codes: ProblemsDto["products"][number]["codes"]) =>
  ({ file: `wms/customers/c/products/${name}.json`, name, root: "wms" as const, customer: "c", errors, warnings, infos: 0, codes });
const data: ProblemsDto = { indexing: false, products: [
  p("alpha", 1, 5, { "json-syntax": 1 }), p("beta", 9, 0, { "file-missing": 9 }), p("gamma", 4, 2, { "json-syntax": 4 }),
] };

beforeEach(() => { apiMock.mockReset(); apiMock.mockResolvedValue(data); });
afterEach(cleanup);

const show = async () => { render(<ProblemsView change={{ seq: 0 }} />); await act(async () => {}); };
const names = () => [...document.querySelectorAll("tbody tr td:first-child")].map((e) => e.textContent);

describe("ProblemsView", () => {
  it("sorts by errors", async () => {
    await show();
    expect(names()).toEqual(["beta", "gamma", "alpha"]); // default: errors descending
    fireEvent.click(screen.getByRole("button", { name: /Warnings/ }));
    expect(names()).toEqual(["alpha", "gamma", "beta"]); // warnings descending: 5, 2, 0
    fireEvent.click(screen.getByRole("button", { name: /Errors/ }));
    expect(names()).toEqual(["beta", "gamma", "alpha"]);
    fireEvent.click(screen.getByRole("button", { name: /Errors/ }));
    expect(names()).toEqual(["alpha", "gamma", "beta"]);
  });

  it("filters by code", async () => {
    await show();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "json-syntax" } });
    expect(names().sort()).toEqual(["alpha", "gamma"]);
  });

  it("rows link to products", async () => {
    await show();
    expect(screen.getByRole("link", { name: "beta" }).getAttribute("href")).toBe(formatRoute({ view: "product", file: data.products[1].file, mode: "resolved" }));
  });

  it("shows the indexing note and drops a vanished code filter", async () => {
    apiMock.mockResolvedValue({ ...data, indexing: true });
    const view = render(<ProblemsView change={{ seq: 0 }} />);
    await act(async () => {});
    expect(screen.getByText(/Indexing is not finished/)).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "file-missing" } });
    expect(names()).toEqual(["beta"]);
    apiMock.mockResolvedValue({ indexing: false, products: [data.products[0], data.products[2]] });
    view.rerender(<ProblemsView change={{ seq: 1 }} />);
    await act(async () => {});
    expect(names().sort()).toEqual(["alpha", "gamma"]);
    expect(screen.queryByText(/Indexing is not finished/)).toBeNull();
  });

  it("says updating while a rebuild serves the previous results", async () => {
    apiMock.mockResolvedValue({ ...data, indexing: true, updating: true });
    await show();
    expect(screen.getByText("Updating; showing the previous results.")).toBeTruthy();
    expect(screen.queryByText(/Indexing is not finished/)).toBeNull();
    expect(names()).toHaveLength(3);
  });

  it("says when indexing failed, and shows a product's indexing failure", async () => {
    apiMock.mockResolvedValue({ indexing: false, failed: true, products: [
      { ...p("delta", 1, 0, { "index-failed": 1 }), failure: "Indexing this product failed: boom" }] });
    await show();
    expect(screen.getByText(/Indexing failed; see the server log/)).toBeTruthy();
    expect(screen.getByText("Indexing this product failed: boom")).toBeTruthy();
  });
});
