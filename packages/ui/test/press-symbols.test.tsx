import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const postMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), api: (...a: unknown[]) => apiMock(...a) }));
const { PressSymbolsView } = await import("../src/components/PressSymbolsView");

const A = "dali/customers/fmi/products/a.json";
const DTO = {
  customer: "fmi", products: [{ file: A, hash: "ha" }],
  sets: [{ set: "x/laitos", names: ["pilvi", "selkea"] }, { set: "y/classic", names: ["selkea"] }],
  uses: { "x/laitos/selkea": [A], "x/laitos/pilvi": [A], "x/gone/z": [A] },
};
const PRODUCT = { views: [{ layers: [{ layer_type: "symbol", symbols: [{ value: 1, symbol: "x/laitos/selkea" }, { value: 2, symbol: "x/laitos/pilvi" }] }] }] };
beforeEach(() => {
  postMock.mockReset(); apiMock.mockReset();
  apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/symbols" ? DTO
    : path === "/api/file" ? { file: A, kind: "json", hash: "ha", issues: [], text: JSON.stringify(PRODUCT) }
    : { text: '<symbol id="s"><circle r="1"/></symbol>' }));
  postMock.mockResolvedValue({ status: 200, body: { files: [], undoId: "u" } });
});
afterEach(cleanup);

describe("press symbol sets", () => {
  it("lists sets, unknown symbols, and previews a set", async () => {
    render(<PressSymbolsView customer="fmi" />);
    await act(async () => {});
    expect(screen.getByRole("button", { name: "x/laitos" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Missing symbols" }).textContent).toContain("x/gone/z");
    fireEvent.click(screen.getByRole("button", { name: "x/laitos" }));
    await act(async () => {});
    expect(screen.getByLabelText("Symbol x/laitos/selkea").querySelector("use")).toBeTruthy();
  });
  it("swaps a product's set, reporting what the new set lacks", async () => {
    render(<PressSymbolsView customer="fmi" />);
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Product"), { target: { value: A } });
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("From set"), { target: { value: "x/laitos" } });
    fireEvent.change(screen.getByLabelText("To set"), { target: { value: "y/classic" } });
    expect(screen.getByRole("region", { name: "Swap a symbol set" }).textContent).toContain("y/classic has no pilvi");
    fireEvent.click(screen.getByRole("button", { name: "Swap" }));
    await act(async () => {});
    expect(postMock.mock.calls[0]![1]).toEqual({ label: "Symbols of a.json: x/laitos → y/classic", edits: [{ file: A, baseHash: "ha",
      json: [{ op: "set", path: ["views", 0, "layers", 0, "symbols", 0, "symbol"], value: "y/classic/selkea" }] }] });
  });
});
