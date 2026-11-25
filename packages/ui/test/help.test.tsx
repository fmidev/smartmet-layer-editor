import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HelpButton, HelpProvider, useHelpTopic } from "../src/help/Help";

afterEach(cleanup);
function Topic({ id }: { id: string }) { useHelpTopic(id); return null; }
const title = () => screen.getByRole("dialog").querySelector("h3")!.textContent;

describe("context help", () => {
  it("? opens the general help where no view says otherwise; Esc closes it", () => {
    render(<HelpProvider><p>x</p></HelpProvider>);
    fireEvent.keyDown(document.body, { key: "?" });
    expect(title()).toBe("Slayer");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the most specific topic in use, whatever order the views were shown in", () => {
    // children run their effects first: the polygon registers before the canvas
    render(<HelpProvider><Topic id="press-canvas" /><Topic id="product-text" /><Topic id="press-polygon" /></HelpProvider>);
    fireEvent.keyDown(document.body, { key: "?" });
    expect(title()).toBe("Shaped text block");
    expect(screen.getByRole("dialog").textContent).toContain("Alt-click a corner");
    expect(screen.getByRole("dialog").textContent).not.toContain("Ctrl-G");
  });

  it("the menu reaches the other topics and marks those in use", () => {
    render(<HelpProvider><Topic id="press-canvas" /><HelpButton /></HelpProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(title()).toBe("Press canvas");
    fireEvent.click(screen.getByRole("button", { name: "Other topics" }));
    const menu = screen.getByRole("navigation", { name: "Help topics" });
    expect(menu.textContent).toContain("Product");
    fireEvent.click(screen.getByRole("button", { name: "Shaped text block" }));
    expect(title()).toBe("Shaped text block");
    fireEvent.click(screen.getByRole("button", { name: "Other topics" }));
    expect(screen.getByRole("button", { name: "Press canvas" }).parentElement!.textContent).toContain("(in use)");
  });

  it("? typed in a field is a character", () => {
    render(<HelpProvider><input aria-label="f" /></HelpProvider>);
    fireEvent.keyDown(screen.getByLabelText("f"), { key: "?" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a view that goes away takes its topic with it", () => {
    const r = render(<HelpProvider><Topic id="press-canvas" /><Topic id="press-polygon" /></HelpProvider>);
    r.rerender(<HelpProvider><Topic id="press-canvas" /></HelpProvider>);
    act(() => { fireEvent.keyDown(document.body, { key: "?" }); });
    expect(title()).toBe("Press canvas");
  });
});
