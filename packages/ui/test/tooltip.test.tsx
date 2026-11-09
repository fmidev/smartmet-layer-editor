import { act, cleanup, render } from "@testing-library/react";
import type { ProductDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CodeViewProps } from "../src/components/CodeView";
import { formatRoute } from "../src/route";

// The resolved view's hover tooltip: CodeView is replaced so the tooltip source ProductView passes can be called.
const props: { last?: CodeViewProps } = {};
vi.mock("../src/components/CodeView", () => ({ CodeView: (p: CodeViewProps) => { props.last = p; return null; } }));
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api: (...a: unknown[]) => apiMock(...a) }));
const { ProductView } = await import("../src/components/ProductView");

const F = "wms/customers/fmi/products/a.json";
const INC = "wms/customers/fmi/layers/inc.json";
const text = '{\n  "name": "x",\n  "inc": { "a": 1 }\n}';
const dto: ProductDto = {
  product: { file: F, name: "a", root: "wms", customer: "fmi" },
  raw: { text, sourceLines: [1, 2, 3, 4] }, hasVariants: false, qids: [], ids: [], issues: [],
  layers: [{ index: 0, outline: [], resolved: { text, spans: [
    { from: 0, to: text.length, source: { file: F, line: 1 } },
    { from: 26, to: 36, source: { file: INC, line: 7, via: "include" } },
    { from: 33, to: 34, source: { file: INC, line: 9, via: "ref" } },
  ] } }],
};

afterEach(() => { cleanup(); props.last = undefined; });

describe("resolved hover tooltip", () => {
  it("names the source file, line and via, and links to it; the innermost span wins", async () => {
    apiMock.mockResolvedValue(dto);
    render(<ProductView route={{ view: "product", file: F, mode: "resolved" }} change={{ seq: 0 }} />);
    await act(async () => {});
    const tooltip = props.last!.tooltip!;
    expect(tooltip(28)).toEqual({ text: `from ${INC}:7 (via include)`, link: formatRoute({ view: "file", file: INC, line: 7 }) });
    expect(tooltip(33)).toEqual({ text: `from ${INC}:9 (via ref)`, link: formatRoute({ view: "file", file: INC, line: 9 }) });
    expect(tooltip(3)).toEqual({ text: `from ${F}:1`, link: formatRoute({ view: "file", file: F, line: 1 }) });
    expect(tooltip(text.length)).toBeUndefined();
  });

  it("raw mode has no tooltip", async () => {
    apiMock.mockResolvedValue(dto);
    render(<ProductView route={{ view: "product", file: F, mode: "raw" }} change={{ seq: 0 }} />);
    await act(async () => {});
    expect(props.last!.tooltip).toBeUndefined();
  });
});
