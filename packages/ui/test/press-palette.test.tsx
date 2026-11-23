import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const postMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), api: (...a: unknown[]) => apiMock(...a) }));
const { ApiError } = await import("../src/api");
const { PressPalette, pageColours, naiveCmyk } = await import("../src/components/PressPalette");

const P = "dali/customers/press/products/dalipress/p.json";
const PAL = "dali/customers/press/palettes/p.json";
const notify = vi.fn();
const body = () => postMock.mock.calls.at(-1)![1];
const SVG = `<svg><rect fill="#FF0000"/><path stroke="#f00"/><text style="fill:rgb(0, 0, 255)"/><g fill="#a0138e"/></svg>`;

beforeEach(() => {
  postMock.mockReset(); apiMock.mockReset(); notify.mockReset();
  postMock.mockResolvedValue({ status: 200, body: { files: [{ file: PAL, hash: "h1" }], undoId: "u" } });
});
afterEach(cleanup);

describe("palette helpers", () => {
  it("collects the page colours, most used first", () => {
    expect(pageColours(SVG)).toEqual(["#ff0000", "#a0138e", "#0000ff"]);
  });
  it("estimates inks", () => {
    expect(naiveCmyk("#ff0000")).toEqual([0, 100, 100, 0]);
    expect(naiveCmyk("#000000")).toEqual([0, 0, 0, 100]);
    expect(naiveCmyk("#ffffff")).toEqual([0, 0, 0, 0]);
  });
});

describe("palette editor", () => {
  it("edits an ink and offers the page colours not in the palette", async () => {
    apiMock.mockResolvedValue({ file: PAL, kind: "json", hash: "h0", issues: [], text: '{\n "#A0138E": [40, 100, 0, 0]\n}\n' });
    render(<PressPalette productFile={P} palette="palettes/p.json" svgText={SVG} notify={notify} />);
    await act(async () => {});
    const k = screen.getByLabelText("K of #A0138E");
    fireEvent.change(k, { target: { value: "5" } });
    fireEvent.keyDown(k, { key: "Enter" });
    await act(async () => {});
    expect(body().edits[0]).toEqual({ file: PAL, baseHash: "h0", json: [{ op: "set", path: ["#A0138E"], value: [40, 100, 0, 5] }] });
    // #a0138e is known (case insensitive); red and blue are offered
    expect(screen.queryByTitle("Add #a0138e")).toBeNull();
    fireEvent.click(screen.getByTitle("Add #ff0000"));
    await act(async () => {});
    expect(body().edits[0].json).toEqual([{ op: "set", path: ["#ff0000"], value: [0, 100, 100, 0] }]);
  });
  it("creates a missing palette with the first colour", async () => {
    apiMock.mockRejectedValue(new ApiError("Request failed (404)", 404));
    render(<PressPalette productFile={P} palette="palettes/p.json" svgText={undefined} notify={notify} />);
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("New palette colour"), { target: { value: "#00FF00" } });
    fireEvent.click(screen.getByRole("button", { name: "Add colour" }));
    await act(async () => {});
    expect(body().edits[0]).toEqual({ file: PAL, baseHash: "", create: "{\n}\n", json: [{ op: "set", path: ["#00ff00"], value: [100, 0, 100, 0] }] });
  });
  it("refuses a path outside the customer directory", async () => {
    render(<PressPalette productFile={P} palette="../x.json" svgText={undefined} notify={notify} />);
    expect(screen.getByText(/inside the customer directory/)).toBeTruthy();
  });
});
