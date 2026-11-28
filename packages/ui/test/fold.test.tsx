import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Fold } from "../src/components/Fold";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("a collapsible section", () => {
  it("starts as its default; the reader's choice is remembered per section", () => {
    render(<Fold id="a" title="Press settings" defaultOpen={false}><p>inside</p></Fold>);
    const d = screen.getByText("Press settings").closest("details")!;
    expect(d.open).toBe(false);
    d.open = true;
    fireEvent(d, new Event("toggle"));
    cleanup();
    render(<><Fold id="a" title="Press settings" defaultOpen={false}><p>inside</p></Fold><Fold id="b" title="Template" defaultOpen><p>t</p></Fold></>);
    expect(screen.getByText("Press settings").closest("details")!.open).toBe(true);
    expect(screen.getByText("Template").closest("details")!.open).toBe(true);
  });

  it("folding a section inside another changes only the inner one", () => {
    render(<Fold id="outer" title="Customer settings" defaultOpen><Fold id="inner" title="Variables" defaultOpen={false}><p>v</p></Fold></Fold>);
    const inner = screen.getByText("Variables").closest("details")!;
    inner.open = true;
    fireEvent(inner, new Event("toggle", { bubbles: true }));
    expect(localStorage.getItem("slayer.fold.inner")).toBe("1");
    expect(localStorage.getItem("slayer.fold.outer")).toBeNull();
    expect(screen.getByText("Customer settings").closest("details")!.open).toBe(true);
  });
});
