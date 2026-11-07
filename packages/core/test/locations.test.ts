import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import type { Issue } from "../src/types.js";
import { locatePath, parseJsonDoc } from "../src/jsondoc/parse.js";
import { parseCssDoc } from "../src/cssdoc/cssdoc.js";
import { loadJsonFile } from "../src/resolve/preprocess.js";
import { resolveProduct } from "../src/resolve/product.js";
import { openCheckout, type ProductRef } from "../src/tree/tree.js";
import { checkScale, readScale } from "../src/scale/scale.js";
import { validateProduct } from "../src/validate/validate.js";
import { expandWmsLayers } from "../src/variants/variants.js";
import type { RNode } from "../src/resolve/rnode.js";

const C = "wms/customers/fmi";
const PF = `/conf/${C}/products/p.json`;
const LAYERS = `/conf/${C}/layers`;

const child = (n: RNode, ...path: (string | number)[]): RNode =>
  path.reduce<RNode>((x, k) => (x.kind === "object" ? x.entries.get(k as string)! : x.kind === "array" ? x.items[k as number] : x), n);

describe("issue locations from the parser", () => {
  it("json-syntax has the line and offset of the error", () => {
    const text = '{\n  "a": 1,\n  "b": }\n';
    const i = parseJsonDoc(text, "x.json").issues[0];
    expect(i).toMatchObject({ code: "json-syntax", line: 3, offset: text.indexOf("}") });
  });

  it("trailing-comma has the line and offset of the comma's successor", () => {
    const text = '{\n  "a": [1, 2,],\n  "b": 1\n}\n';
    const i = parseJsonDoc(text).issues[0];
    expect(i.code).toBe("trailing-comma");
    expect(i.line).toBe(2);
    expect(i.offset).toBe(text.indexOf("]"));
  });

  it("css-syntax has the line and offset reported by postcss", () => {
    const text = ".a { fill: red; }\n.b { fill: blue\n";
    const i = parseCssDoc(text, "x.css").issues[0];
    expect(i.code).toBe("css-syntax");
    expect(i.line).toBe(2);
    expect(i.offset).toBe(text.indexOf(".b"));
  });

  it("css rules know their offset; css-duplicate-class points at the second definition", () => {
    const css = ".a { fill: red; }\n/* x */\n.a { fill: blue; }\n";
    expect(parseCssDoc(css).rules.map((r) => r.offset)).toEqual([0, css.lastIndexOf(".a")]);
    const { fs } = fixture({ [`${C}/layers/t.css`]: css });
    const co = openCheckout(fs, "/conf");
    const layer: RNode = {
      kind: "object",
      origin: { file: PF, path: [] },
      entries: new Map<string, RNode>([
        ["layer_type", { kind: "scalar", value: "isoband", origin: { file: PF, path: ["layer_type"] } }],
        ["css", { kind: "scalar", value: "t.css", origin: { file: PF, path: ["css"] } }],
        [
          "isobands",
          {
            kind: "array",
            origin: { file: PF, path: ["isobands"] },
            items: [
              {
                kind: "object",
                origin: { file: PF, path: ["isobands", 0] },
                entries: new Map<string, RNode>([
                  ["attributes", { kind: "object", origin: { file: PF, path: ["isobands", 0, "attributes"] }, entries: new Map([["class", { kind: "scalar", value: "a", origin: { file: PF, path: [] } } as RNode]]) }],
                ]),
              },
            ],
          },
        ],
      ]),
    };
    const s = readScale(co, "wms", "fmi", layer)!;
    const dup = checkScale(s, s.cssDoc).find((i) => i.code === "css-duplicate-class")!;
    expect(dup).toMatchObject({ file: `${LAYERS}/t.css`, line: 3, offset: css.lastIndexOf(".a") });
  });
});

describe("locatePath", () => {
  const text = '{\n  "a": [10, {"b": true}],\n  "c": 1,\n  "c": "last"\n}\n';
  const doc = parseJsonDoc(text);

  it("finds a value by key and index, with line, offset and length", () => {
    expect(locatePath(doc, ["a", 1, "b"])).toEqual({ offset: text.indexOf("true"), length: 4, line: 2 });
    expect(locatePath(doc, ["a", 0])).toEqual({ offset: text.indexOf("10"), length: 2, line: 2 });
    expect(locatePath(doc, [])).toEqual({ offset: 0, length: text.trimEnd().length, line: 1 });
  });

  it("a duplicated key is the last one, as parsing resolves it", () => {
    expect(locatePath(doc, ["c"])).toEqual({ offset: text.indexOf('"last"'), length: 6, line: 4 });
  });

  it("undefined for a missing key, an index out of range or a path through a scalar", () => {
    expect(locatePath(doc, ["x"])).toBeUndefined();
    expect(locatePath(doc, ["a", 2])).toBeUndefined();
    expect(locatePath(doc, ["c", "d"])).toBeUndefined();
    expect(locatePath(doc, ["a", "0"])).toBeUndefined();
    expect(locatePath(parseJsonDoc("{"), ["a"])).toBeUndefined();
  });
});

describe("origin offsets", () => {
  it("loadJsonFile gives every node the offset and length of its value", () => {
    const text = '{\n  "a": [1, {"b": "x"}],\n  "a2": null\n}\n';
    const { fs } = fixture({ "x.json": text });
    const n = loadJsonFile(fs, "/conf/x.json", [])!;
    expect(n.origin).toMatchObject({ file: "/conf/x.json", path: [], offset: 0, length: text.trimEnd().length });
    expect(child(n, "a").origin).toMatchObject({ path: ["a"], offset: text.indexOf("["), length: text.indexOf("]") - text.indexOf("[") + 1 });
    expect(child(n, "a", 1, "b").origin).toMatchObject({ path: ["a", 1, "b"], offset: text.indexOf('"x"'), length: 3 });
    expect(child(n, "a2").origin).toMatchObject({ offset: text.indexOf("null"), length: 4 });
  });

  it("nodes created by a substitution have no offset; included and referenced nodes keep theirs", () => {
    const inc = '{ "k": "v" }\n';
    const { fs } = fixture({
      [`${C}/products/p.json`]: '{ "x": "json:inc.json", "y": "ref:x", "views": [{ "qid": "l" }] }\n',
      [`${C}/layers/inc.json`]: inc,
    });
    const co = openCheckout(fs, "/conf");
    const p: ProductRef = { root: "wms", customer: "fmi", file: PF, name: "p", layerName: "fmi:p" };
    const r = resolveProduct(co, p, { substitutions: new Map([["l.z", 5]]) });
    expect(child(r.root!, "x").origin).toMatchObject({ file: `${LAYERS}/inc.json`, via: "include", offset: 0 });
    expect(child(r.root!, "y", "k").origin).toMatchObject({ file: `${LAYERS}/inc.json`, offset: inc.indexOf('"v"') });
    const z = child(r.root!, "views", 0, "z").origin;
    expect(z.via).toBe("substitution");
    expect(z.offset).toBeUndefined();
    expect(z.length).toBeUndefined();
  });
});

describe("issues located through origins", () => {
  const text = '{\n  "title": "T",\n  "views": [\n    { "layers": [{ "qid": 12, "layer_type": "text", "x": "ref:nope" }] }\n  ]\n}\n';
  const setup = () => {
    const { fs } = fixture({ [`${C}/products/p.json`]: text });
    const co = openCheckout(fs, "/conf");
    const p: ProductRef = { root: "wms", customer: "fmi", file: PF, name: "p", layerName: "fmi:p" };
    return { co, p };
  };
  const find = (issues: Issue[], code: string) => issues.find((i) => i.code === code)!;

  it("resolution issues get the value's offset and line", () => {
    const { co, p } = setup();
    const issues = expandWmsLayers(co, p).layers[0].issues;
    expect(find(issues, "ref-missing")).toMatchObject({ offset: text.indexOf('"ref:nope"'), line: 4 });
    expect(find(issues, "qid-invalid")).toMatchObject({ offset: text.indexOf("12"), line: 4 });
  });

  it("validateProduct keeps them", () => {
    const { co, p } = setup();
    const issues = validateProduct(co, p);
    expect(find(issues, "ref-missing")).toMatchObject({ line: 4 });
    expect(find(issues, "qid-invalid")).toMatchObject({ line: 4 });
  });

  it("an issue at a substituted key has no offset", () => {
    const { co, p } = setup();
    const r = resolveProduct(co, p, { substitutions: new Map([["x", "json:../up.json"]]) });
    const i = find(r.issues, "subst-upward-path");
    expect(i.offset).toBeUndefined();
    expect(i.line).toBeUndefined();
  });
});
