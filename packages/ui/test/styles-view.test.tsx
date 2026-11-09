import { act, cleanup, render, screen } from "@testing-library/react";
import type { StylesDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatRoute } from "../src/route";

const stylesMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), fetchStyles: (...a: unknown[]) => stylesMock(...a) }));
const { StylesView } = await import("../src/components/StylesView");

const P = "wms/customers/fmi/products/s.json";
const INC = "wms/customers/fmi/layers/styles.json";
afterEach(cleanup);

describe("styles view", () => {
  it("styles show unmatched", async () => {
    const d: StylesDto = { styles: [{ name: "dark", title: "Dark", overrides: [
      { qid: "temp", path: ["styles", 0, "layers", 0], source: { file: P, line: 12 }, value: { qid: "temp", css: "dark.css" },
        base: { path: ["views", 0, "layers", 0], layerType: "isoband", qid: "temp", source: { file: P, line: 4 } } },
      { qid: "gone", path: ["styles", 0, "layers", 1], source: { file: INC, line: 3 }, value: { qid: "gone" }, issue: "style-qid-unmatched" },
    ] }] };
    stylesMock.mockResolvedValue(d);
    render(<StylesView product={P} change={{ seq: 0 }} />);
    await act(async () => {});
    expect(stylesMock).toHaveBeenCalledWith(P);
    expect(screen.getByText(/Style dark/)).toBeTruthy();
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0].textContent).toContain('{"qid":"temp","css":"dark.css"}');
    expect(rows[0].textContent).toContain("isoband temp");
    expect(rows[0].textContent).not.toContain("unmatched");
    expect(rows[1].textContent).toContain("unmatched");
    expect(rows[1].textContent).toContain("no base layer has this qid");
    const edits = screen.getAllByRole("link", { name: "Edit" });
    expect(edits[0].getAttribute("href")).toBe(formatRoute({ view: "product", file: P, mode: "raw", line: 12 }));
    expect(edits[1].getAttribute("href")).toBe(formatRoute({ view: "file", file: INC, line: 3 }));
  });
});
