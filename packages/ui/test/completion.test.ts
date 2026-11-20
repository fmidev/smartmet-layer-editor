import { layerSchema } from "@smartmet-layer-editor/core";
import { describe, expect, it, vi } from "vitest";
import { completeMembers, docAt, docText, includeOptions, includePrefix, schemaCompletion, spotAt } from "../src/edit/completion";

const at = (text: string) => text.indexOf("|");
const strip = (text: string) => text.replace("|", "");

describe("member completion for isoband", () => {
  it("offers the schema's settings, with docs, in a member name of an isoband layer", () => {
    const t = '{"layers":[{"layer_type":"isoband","pa|"}]}';
    const r = completeMembers(strip(t), at(t))!;
    expect(r.from).toBe(strip(t).indexOf('"pa') + 1);
    const labels = r.options.map((o) => o.label);
    const own = Object.keys(layerSchema("isoband")!.settings);
    for (const n of own) expect(labels).toContain(n);
    expect(labels).toContain("qid");
    expect(r.options.find((o) => o.label === own[0])!.info).toBeTruthy();
  });

  it("uses a layer_type that comes after the cursor, and closes an unterminated name", () => {
    const t = '{"pa|": 1, "layer_type": "isoband"}';
    expect(completeMembers(strip(t), at(t))!.options.map((o) => o.label)).toContain("parameter");
    const u = '{"layer_type":"isoband","p|';
    const o = completeMembers(strip(u), at(u))!.options.find((x) => x.label === "parameter")!;
    expect(o.apply).toBe('parameter"');
  });

  it("replaces the whole name under the cursor, not just the part before it", () => {
    const t = '{"layer_type":"isoband","par|ameter":1}';
    const r = completeMembers(strip(t), at(t))!;
    expect(strip(t).slice(r.from, r.to)).toBe("parameter");
    const u = '{"layers":["json:iso|bands/t.json"]}';
    const p = includePrefix(strip(u), at(u))!;
    expect(strip(u).slice(p.from, p.to)).toBe("isobands/t.json");
  });

  it("offers nothing in a value, for an unknown type, or without layer_type", () => {
    for (const t of ['{"layer_type":"isoband","parameter":"Te|"}', '{"layer_type":"nope","p|":1}', '{"p|":1}']) {
      expect(completeMembers(strip(t), at(t)), t).toBeUndefined();
    }
  });
});

describe("member completion inside structures", () => {
  const labels = (t: string) => completeMembers(strip(t), at(t))?.options.map((o) => o.label);

  it("offers the members of the structure a setting holds", () => {
    expect(labels('{"layer_type":"isoband","smoother":{"m|"}}')).toEqual(expect.arrayContaining(["method", "radius", "passes", "size", "degree"]));
    expect(labels('{"layer_type":"isoline","filter":{"type":"taubin","validate":{"t|"}}}')).toEqual(["bisect", "debug", "enabled", "tries"]);
    expect(labels('{"layer_type":"isoband","isobands":[{"lolimit":0},{"h|"}]}')).toContain("hilimit");
    expect(labels('{"smoother":{"r|"},"layer_type":"isoband"}')).toContain("radius");
  });

  it("finds the layer through views and arrays, and stops at free-form objects", () => {
    expect(labels('{"views":[{"layers":[{"layer_type":"isoband","filter":{"|"}}]}]}')).toContain("bezier");
    expect(labels('{"layer_type":"isoband","attributes":{"f|"}}')).toBeUndefined();
    expect(labels('{"views":[{"q|"}]}')).toBeUndefined();
  });

  it("documents members of structures in the hover", () => {
    const t = '{"layer_type":"isoband","smoother":{"method":"box"}}';
    const d = docAt(t, t.indexOf("method") + 1)!;
    expect(d.doc.name).toBe("method");
    expect(docText(d.doc)).toContain("box");
    expect(docAt(t, t.indexOf("smoother") + 1)!.doc.name).toBe("smoother");
  });
});

describe("doc tooltip", () => {
  it("documents a member name of a layer, and nothing else", () => {
    const text = '{"layer_type":"isoband","parameter":"Temperature","foo":1}';
    const name = Object.keys(layerSchema("isoband")!.settings)[0];
    const t2 = `{"layer_type":"isoband","${name}":1}`;
    const d = docAt(t2, t2.indexOf(name) + 1)!;
    expect(t2.slice(d.from, d.to)).toBe(name);
    expect(docText(d.doc)).toContain(name);
    expect(docAt(text, text.indexOf("Temperature") + 2)).toBeUndefined(); // a value
    expect(docAt(text, text.indexOf("foo") + 1)).toBeUndefined(); // not a setting
    expect(docAt(text, text.indexOf("qid"))).toBeUndefined();
  });
});

describe("json: completion lists lookup order", () => {
  const cands = [
    { name: "isobands/t.json", file: "wms/customers/fmi/layers/isobands/t.json", picked: true },
    { name: "isobands/t.json", file: "wms/resources/layers/isobands/t.json", picked: false },
  ];
  it("finds the text after json: and keeps the server's order and the picked file", () => {
    const t = '{"layers":["json:iso|"]}';
    const p = includePrefix(strip(t), at(t))!;
    expect(p.prefix).toBe("iso");
    expect(strip(t).slice(p.from - 5, p.from)).toBe("json:");
    expect(includePrefix('{"a":"json:x"}', 8)).toBeUndefined(); // inside the "json:" itself
    const o = includeOptions(cands);
    expect(o.map((x) => x.detail)).toEqual([cands[0].file, `${cands[1].file} (shadowed)`]);
    expect(o[0].boost!).toBeGreaterThan(o[1].boost!);
  });

  it("the source asks the includes callback with the typed prefix", async () => {
    const includes = vi.fn().mockResolvedValue({ candidates: cands });
    const src = schemaCompletion(() => ({ includes }));
    const t = '{"layers":["json:iso|"]}';
    const ctx = { state: { readOnly: false, doc: { toString: () => strip(t) } }, pos: at(t), aborted: false } as never;
    const r = (await src(ctx))!;
    expect(includes).toHaveBeenCalledWith("iso");
    expect(r.options.map((o) => o.label)).toEqual(["isobands/t.json", "isobands/t.json"]);
    // typing on filters the fetched list; deleting past the fetched prefix needs a refetch
    const valid = r.validFor as (t: string) => boolean;
    expect(valid("iso")).toBe(true);
    expect(valid("isob")).toBe(true);
    expect(valid("is")).toBe(false);
    includes.mockResolvedValue({ candidates: cands, truncated: true });
    expect(((await src(ctx))!.validFor as () => boolean)()).toBe(false);
    const ro = { state: { readOnly: true, doc: { toString: () => strip(t) } }, pos: at(t), aborted: false } as never;
    expect(await src(ro)).toBeNull();
  });
});

describe("spotAt", () => {
  it("skips comments and tells keys from values", () => {
    const t = '{ // "x"\n "a": "b|" }';
    const s = spotAt(strip(t), at(t))!;
    expect(s.role).toBe("value");
    expect(s.key).toBe("a");
  });

  it("gives the path from the nearest layer", () => {
    const t = '{"layer_type":"isoband","isobands":[{},{"label":{"f|"}}]}';
    const s = spotAt(strip(t), at(t))!;
    expect(s.layerType).toBe("isoband");
    expect(s.path).toEqual(["isobands", 1, "label"]);
    const u = '{"layer_type":"isoband","p|"}';
    expect(spotAt(strip(u), at(u))!.path).toEqual([]);
  });
});
