import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatRoute, parseRoute } from "../src/route";

const postMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), api: (...a: unknown[]) => apiMock(...a) }));
const { PressLocationsView } = await import("../src/components/PressLocationsView");

const A = "dali/customers/fmi/products/a.json", B = "dali/customers/fmi/products/b.json";
const DTO = {
  customer: "fmi",
  products: [{ file: A, hash: "ha" }, { file: B, hash: "hb" }],
  groups: [
    { name: "Oulu", longitude: 25.47, latitude: 65.01, uses: [{ file: A, path: ["views", 0, "layers", 0, "locations", 0] }, { file: B, path: ["views", 0, "layers", 2, "location"] }] },
    { name: "Oulu", longitude: 25.5, latitude: 65, uses: [{ file: B, path: ["views", 0, "layers", 1, "locations", 3] }] },
  ],
};
beforeEach(() => {
  postMock.mockReset(); apiMock.mockReset();
  apiMock.mockResolvedValue(DTO);
  postMock.mockResolvedValue({ status: 200, body: { files: [], undoId: "u" } });
});
afterEach(cleanup);

describe("press locations view", () => {
  it("routes", () => {
    expect(parseRoute("#/press-locations/fmi")).toEqual({ view: "press-locations", customer: "fmi" });
    expect(formatRoute({ view: "press-locations", customer: "fmi" })).toBe("#/press-locations/fmi");
    expect(parseRoute("#/press-locations/a%2Fb")).toEqual({ view: "home" });
  });
  it("renames a place in every product as one batch, and warns about differing coordinates", async () => {
    render(<PressLocationsView customer="fmi" />);
    await act(async () => {});
    expect(screen.getAllByText(/differs elsewhere/)).toHaveLength(2);
    const name = screen.getAllByLabelText("Name of Oulu")[0]!;
    fireEvent.change(name, { target: { value: "Oulu lentoasema" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await act(async () => {});
    const [path, body] = postMock.mock.calls[0]!;
    expect(path).toBe("/api/edit");
    expect(body).toEqual({ label: "Location Oulu in 2 products", edits: [
      { file: A, baseHash: "ha", json: [{ op: "set", path: ["views", 0, "layers", 0, "locations", 0, "name"], value: "Oulu lentoasema" }] },
      { file: B, baseHash: "hb", json: [{ op: "set", path: ["views", 0, "layers", 2, "location", "name"], value: "Oulu lentoasema" }] },
    ] });
    expect(apiMock).toHaveBeenCalledTimes(2); // read again after the change
  });
});
