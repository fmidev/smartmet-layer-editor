import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PressShape, type Pt } from "../src/components/PressShape";

afterEach(cleanup);
const TRI: Pt[] = [[0, 0], [40, 0], [20, 30]];
// the page is the layer shifted by (100, 0) and scaled by 2; a screen pixel is half a layer unit
const show = (points: Pt[], onCommit = vi.fn((_p: Pt[], _l: string) => Promise.resolve(true))) => {
  render(<svg><PressShape points={points} size={10} onCommit={onCommit}
    toPage={([x, y]) => [100 + 2 * x, 2 * y]} toLayerVector={(sx, sy) => [sx / 2, sy / 2]} /></svg>);
  return onCommit;
};
const pointer = (type: string, target: EventTarget, init: { clientX?: number; clientY?: number; altKey?: boolean; button?: number }) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init });
  act(() => { target.dispatchEvent(e); });
};

describe("press shape", () => {
  it("draws the polygon and its corners in page coordinates", () => {
    show(TRI);
    expect(document.querySelector("polygon")!.getAttribute("points")).toBe("100,0 180,0 140,60");
    const c = screen.getByLabelText(/^Corner 2/);
    expect([c.getAttribute("x"), c.getAttribute("y")]).toEqual(["175", "-5"]);
  });

  it("dragging a corner moves it by the pointer movement in layer units", async () => {
    const commit = show(TRI);
    pointer("pointerdown", screen.getByLabelText(/^Corner 3/), { clientX: 10, clientY: 10 });
    pointer("pointermove", window, { clientX: 30, clientY: 14 });
    expect(document.querySelector("polygon")!.getAttribute("points")).toBe("100,0 180,0 160,64");
    pointer("pointerup", window, {});
    expect(commit).toHaveBeenCalledWith([[0, 0], [40, 0], [30, 32]], "Move a shape corner");
  });

  it("a click on a corner without moving saves nothing", () => {
    const commit = show(TRI);
    pointer("pointerdown", screen.getByLabelText(/^Corner 1/), { clientX: 10, clientY: 10 });
    pointer("pointerup", window, {});
    expect(commit).not.toHaveBeenCalled();
  });

  it("an edge's middle handle adds a corner there, moved by the drag", () => {
    const commit = show(TRI);
    pointer("pointerdown", screen.getByLabelText("Add a corner after corner 1"), { clientX: 0, clientY: 0 });
    pointer("pointermove", window, { clientX: 0, clientY: -10 });
    pointer("pointerup", window, {});
    expect(commit).toHaveBeenCalledWith([[0, 0], [20, -5], [40, 0], [20, 30]], "Add a shape corner");
  });

  it("Alt-click removes a corner while more than 3 remain", () => {
    const commit = show(TRI);
    pointer("pointerdown", screen.getByLabelText(/^Corner 1/), { altKey: true });
    expect(commit).not.toHaveBeenCalled();
    cleanup();
    const commit4 = show([...TRI, [0, 30]]);
    pointer("pointerdown", screen.getByLabelText(/^Corner 2/), { altKey: true });
    expect(commit4).toHaveBeenCalledWith([[0, 0], [20, 30], [0, 30]], "Remove a shape corner");
  });

  it("a refused save puts the outline back", async () => {
    show(TRI, vi.fn(() => Promise.resolve(false)));
    pointer("pointerdown", screen.getByLabelText(/^Corner 1/), { clientX: 0, clientY: 0 });
    pointer("pointermove", window, { clientX: 10, clientY: 0 });
    pointer("pointerup", window, {});
    await act(async () => {});
    expect(document.querySelector("polygon")!.getAttribute("points")).toBe("100,0 180,0 140,60");
  });
});
