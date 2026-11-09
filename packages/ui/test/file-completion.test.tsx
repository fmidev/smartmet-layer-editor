import { act, cleanup, render } from "@testing-library/react";
import type { FileDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompletionDeps } from "../src/edit/completion";

// CodeView is replaced: these tests check what FileView hands it for completion.
const seen: { schema?: CompletionDeps; editable?: boolean }[] = [];
vi.mock("../src/components/CodeView", () => ({
  CodeView: (p: { schema?: CompletionDeps; editable?: boolean }) => { seen.push({ schema: p.schema, editable: p.editable }); return null; },
}));
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api: (...a: unknown[]) => apiMock(...a) }));
const { FileView } = await import("../src/components/FileView");

const F = "wms/customers/fmi/layers/iso.json";
const P1 = "wms/customers/fmi/products/a.json";
const P2 = "wms/customers/fmi/products/b.json";
const dto = (over: Partial<FileDto> = {}): FileDto => ({
  file: F, kind: "json", text: '{"layer_type":"isoband"}', hash: "h",
  compact: { text: '{\n  layer_type: "isoband"\n}', sourceLines: [1, 1, 1] }, issues: [], ...over,
});

beforeEach(() => { apiMock.mockReset(); seen.length = 0; });
afterEach(cleanup);

async function show(d: FileDto, fromProduct?: string) {
  apiMock.mockResolvedValue(d);
  render(<FileView route={{ view: "file", file: d.file }} change={{ seq: 0 }} fromProduct={fromProduct} />);
  await act(async () => {});
  return seen[seen.length - 1];
}

describe("file view completion", () => {
  it("the compact JSON editor gets schema completion; json: names are looked up for the first product using the file", async () => {
    const last = await show(dto({ usedBy: [{ file: P1, name: "a" }, { file: P2, name: "b" }], duplicates: [] }));
    expect(last.editable).toBe(true);
    expect(last.schema).toBeDefined();
    apiMock.mockResolvedValue({ candidates: [] });
    await last.schema!.includes!("iso");
    expect(apiMock).toHaveBeenLastCalledWith("/api/includes", { product: P1, prefix: "iso" });
  });

  it("the product the user came from is the lookup context", async () => {
    const last = await show(dto({ usedBy: [{ file: P1, name: "a" }, { file: P2, name: "b" }], duplicates: [] }), P2);
    apiMock.mockResolvedValue({ candidates: [] });
    await last.schema!.includes!("");
    expect(apiMock).toHaveBeenLastCalledWith("/api/includes", { product: P2, prefix: "" });
  });

  it("without a product using the file: member completion only", async () => {
    const last = await show(dto({ usedBy: [], duplicates: [] }));
    expect(last.schema).toEqual({});
    expect((await show(dto())).schema).toEqual({}); // not indexed yet
  });

  it("no schema for CSS files", async () => {
    const last = await show(dto({ file: F.replace(".json", ".css"), kind: "css", text: ".a{}", compact: undefined }));
    expect(last.schema).toBeUndefined();
  });
});
