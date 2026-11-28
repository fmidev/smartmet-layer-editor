import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getJsonMock = vi.fn();
const getBlobMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  getJson: (...a: unknown[]) => getJsonMock(...a), getBlob: (...a: unknown[]) => getBlobMock(...a) }));
const { ReferenceControl, ReferenceImage, useReference } = await import("../src/components/PressReference");

const F = "dali/customers/press/products/converted/local_paper.json";
const LIST = { configured: true, references: [
  { name: "2111Local_Paper.pdf", kind: "pdf", modified: "2026-11-21T00:00:00Z" },
  { name: "2011Local_Paper.pdf", kind: "pdf", modified: "2026-11-20T00:00:00Z" },
] };

function Host({ file }: { file: string }) {
  const ref = useReference(file);
  return <div><ReferenceControl ctl={ref} /><ReferenceImage ctl={ref} size={{ width: 400, height: 380 }} /></div>;
}

beforeEach(() => {
  localStorage.clear();
  getJsonMock.mockReset(); getBlobMock.mockReset();
  getJsonMock.mockResolvedValue({ ok: true, value: LIST });
  getBlobMock.mockResolvedValue({ ok: true, value: new Blob(["png"]) });
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:ref${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

describe("reference overlay", () => {
  it("lists the published pages; a choice lays it over the page, at the page's size", async () => {
    render(<Host file={F} />);
    await act(async () => {});
    expect(getJsonMock).toHaveBeenCalledWith("/api/press/references", { product: F });
    const sel = screen.getByLabelText("Reference") as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => o.value)).toEqual(["", "2111Local_Paper.pdf", "2011Local_Paper.pdf"]);
    expect(document.querySelector("img.press-reference")).toBeNull();
    fireEvent.change(sel, { target: { value: "2011Local_Paper.pdf" } });
    await act(async () => {});
    expect(getBlobMock).toHaveBeenCalledWith("/api/press/reference", { product: F, name: "2011Local_Paper.pdf" });
    const img = document.querySelector("img.press-reference") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("blob:ref1");
    expect(img.style.width).toBe("400px");
    expect(img.style.height).toBe("380px");
    expect(img.style.opacity).toBe("0.5");
  });

  it("opacity and difference; the choice is remembered for the product", async () => {
    render(<Host file={F} />);
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Reference"), { target: { value: "2111Local_Paper.pdf" } });
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Reference opacity"), { target: { value: "0.8" } });
    fireEvent.click(screen.getByLabelText("Difference"));
    const img = document.querySelector("img.press-reference") as HTMLImageElement;
    // a difference is read at full strength: the slider gives way
    expect(img.style.opacity).toBe("1");
    expect(img.style.mixBlendMode).toBe("difference");
    expect(screen.queryByLabelText("Reference opacity")).toBeNull();
    fireEvent.click(screen.getByLabelText("Difference"));
    expect((document.querySelector("img.press-reference") as HTMLImageElement).style.opacity).toBe("0.8");
    fireEvent.click(screen.getByLabelText("Difference"));
    cleanup();
    render(<Host file={F} />);
    await act(async () => {});
    expect((screen.getByLabelText("Reference") as HTMLSelectElement).value).toBe("2111Local_Paper.pdf");
    expect((document.querySelector("img.press-reference") as HTMLImageElement).style.mixBlendMode).toBe("difference");
  });

  it("none hides it and frees the image; a server without --references shows no control", async () => {
    render(<Host file={F} />);
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Reference"), { target: { value: "2111Local_Paper.pdf" } });
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Reference"), { target: { value: "" } });
    await act(async () => {});
    expect(document.querySelector("img.press-reference")).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:ref1");
    cleanup();
    getJsonMock.mockResolvedValue({ ok: true, value: { configured: false, references: [] } });
    render(<Host file={F} />);
    await act(async () => {});
    expect(screen.queryByLabelText("Reference")).toBeNull();
  });

  it("a product without published pages says so; a failed page is reported", async () => {
    getJsonMock.mockResolvedValue({ ok: true, value: { configured: true, references: [] } });
    render(<Host file={F} />);
    await act(async () => {});
    expect(screen.getByText(/No published pages/)).toBeTruthy();
    cleanup();
    getJsonMock.mockResolvedValue({ ok: true, value: LIST });
    getBlobMock.mockResolvedValue({ ok: false, status: 500, body: { error: "pdftoppm failed" } });
    render(<Host file={F} />);
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Reference"), { target: { value: "2111Local_Paper.pdf" } });
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toMatch(/pdftoppm failed/);
  });
});
