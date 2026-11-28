import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const postMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), api: (...a: unknown[]) => apiMock(...a) }));
const { ApiError } = await import("../src/api");
const { PressSettingsFile, settingsFilePath } = await import("../src/components/PressSettingsFile");

const P = "dali/customers/press/products/dalipress/p.json";
const S = "dali/customers/press/press/settings.json";
const notify = vi.fn();
const body = () => postMock.mock.calls.at(-1)![1];
const show = () => render(<PressSettingsFile productFile={P} setting="press/settings.json" notify={notify} />);

beforeEach(() => {
  postMock.mockReset(); apiMock.mockReset(); notify.mockReset();
  postMock.mockResolvedValue({ status: 200, body: { files: [{ file: S, hash: "h1" }], undoId: "u" } });
});
afterEach(cleanup);

describe("press settings file", () => {
  it("resolves the path inside the customer directory only", () => {
    expect(settingsFilePath(P, "press/settings.json")).toBe(S);
    expect(settingsFilePath(P, "../x.json")).toHaveProperty("error");
    expect(settingsFilePath(P, "/etc/x.json")).toHaveProperty("error");
    expect(settingsFilePath(P, "x.txt")).toHaveProperty("error");
  });

  it("a missing file is created by the first change", async () => {
    apiMock.mockRejectedValue(new ApiError("Request failed (404)", 404));
    show();
    await act(async () => {});
    expect(screen.getByRole("region", { name: "Customer settings" }).textContent).toContain("not created yet");
    fireEvent.change(screen.getByLabelText("New switch name"), { target: { value: "snow_season" } });
    fireEvent.click(screen.getByRole("button", { name: "Add switch" }));
    await act(async () => {});
    expect(body()).toEqual({ label: "Switch snow_season", edits: [{ file: S, baseHash: "", create: "{\n}\n",
      json: [{ op: "set", path: ["switches"], value: { snow_season: { value: "default" } } }] }] });
  });

  it("edits a switch value and its dates in the existing file", async () => {
    apiMock.mockResolvedValue({ file: S, kind: "json", hash: "h0", issues: [],
      text: JSON.stringify({ switches: { snow_season: { value: "default", default_dates: ["0112-2802"] } }, variables: { rain: 0.3 } }, null, 2) });
    show();
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Value of snow_season"), { target: { value: "on" } });
    await act(async () => {});
    expect(body().edits[0]).toEqual({ file: S, baseHash: "h0",
      json: [{ op: "set", path: ["switches", "snow_season"], value: { value: "on", default_dates: ["0112-2802"] } }] });
    const dates = screen.getByLabelText("Default dates of snow_season");
    fireEvent.change(dates, { target: { value: "0112-2802, bad" } });
    fireEvent.blur(dates);
    expect(notify).toHaveBeenCalledWith({ kind: "error", text: "bad is not a ddmm-ddmm range" });
    fireEvent.change(screen.getByLabelText("Value of rain"), { target: { value: "0.5" } });
    fireEvent.blur(screen.getByLabelText("Value of rain"));
    await act(async () => {});
    expect(body().edits[0].json).toEqual([{ op: "set", path: ["variables", "rain"], value: 0.5 }]);
  });

  it("says what each variable separates in the customer's symbol mappings", async () => {
    const file = { file: S, kind: "json", hash: "h0", issues: [], text: JSON.stringify({ variables: { k: 0.4, x: 1 } }) };
    const uses = { customer: "press", variables: { k: [{ parameter: "Precipitation1h", below: ["heikkovesisade", "heikkolumisade", "heikkoräntäsade", "heikko4"], above: ["vesisade"], mappings: 3 }] } };
    apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/variables" ? uses : file));
    show();
    await act(async () => {});
    expect(apiMock).toHaveBeenCalledWith("/api/press/variables", { customer: "press" });
    expect(screen.getByRole("region", { name: "Customer settings" }).textContent).toMatch(/limits that the symbol mappings use/);
    expect(screen.getByLabelText("Use of k").textContent).toBe("Precipitation1h: below heikkovesisade, heikkolumisade, heikkoräntäsade…; from it vesisade (3 mappings)");
    expect(screen.getByLabelText("Use of x").textContent).toBe("not used in the customer's symbol mappings");
    // folded until opened: the summary names how many there are
    const fold = screen.getByText("Variables (2)").closest("details")!;
    expect(fold.open).toBe(false);
  });
});
