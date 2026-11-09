import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listProducts, openCheckout, validateProduct, type Fs } from "@smartmet-layer-editor/core";
import { nodeFs } from "@smartmet-layer-editor/core/node";
import { confinedFs } from "../src/confine.js";

let tmp: string;
let root: string;

const write = (abs: string, text: string) => {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
};

beforeAll(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-confine-")));
  root = path.join(tmp, "conf");
  write(`${root}/wms/customers/x/layers/in.json`, '{ "a": 1 }\n');
  write(`${tmp}/outside.json`, '{ "secret": 1 }\n');
  fs.symlinkSync(`${tmp}/outside.json`, `${root}/wms/customers/x/layers/out.json`);
  fs.symlinkSync(`${root}/wms/customers/x/layers/in.json`, `${root}/wms/customers/x/layers/link.json`);
  fs.symlinkSync(tmp, `${root}/wms/customers/x/layers/up`);
  // Sibling prefix: /…/a/conf must not admit /…/a/conf2.
  write(`${tmp}/a/conf/wms/customers/x/layers/in.json`, "{}\n");
  write(`${tmp}/a/conf2/secret.json`, "{}\n");
  fs.symlinkSync(`${tmp}/a/conf2/secret.json`, `${tmp}/a/conf/wms/customers/x/layers/sib.json`);
  fs.symlinkSync(`${tmp}/a/conf2`, `${tmp}/a/conf/wms/customers/x/sibdir`);
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("confinedFs", () => {
  it("confinedFs reads inside files", () => {
    const c = confinedFs(root);
    const layers = `${root}/wms/customers/x/layers`;
    expect(c.readText(`${layers}/in.json`)).toBe('{ "a": 1 }\n');
    expect(new TextDecoder().decode(c.readBytes!(`${layers}/in.json`))).toBe('{ "a": 1 }\n');
    expect(c.isFile(`${layers}/in.json`)).toBe(true);
    expect(c.isDir(layers)).toBe(true);
    expect(c.isDir(root)).toBe(true);
    // A symlink whose target is inside the checkout is followed.
    expect(c.readText(`${layers}/link.json`)).toBe('{ "a": 1 }\n');
    expect(c.list(layers).map((e) => e.name)).toEqual(["in.json", "link.json"]);
    expect(c.readText(`${layers}/missing.json`)).toBeUndefined();
  });

  it("confinedFs hides outside targets", () => {
    const c = confinedFs(root);
    const layers = `${root}/wms/customers/x/layers`;
    expect(nodeFs.readText(`${layers}/out.json`)).toBe('{ "secret": 1 }\n');
    expect(c.readText(`${layers}/out.json`)).toBeUndefined();
    expect(c.readBytes!(`${layers}/out.json`)).toBeUndefined();
    expect(c.isFile(`${layers}/out.json`)).toBe(false);
    expect(c.list(layers).map((e) => e.name)).not.toContain("out.json");
    // Directory symlinks out, and lexical escapes, are outside too.
    expect(c.isDir(`${layers}/up`)).toBe(false);
    expect(c.list(`${layers}/up`)).toEqual([]);
    expect(c.readText(`${layers}/up/outside.json`)).toBeUndefined();
    expect(c.readText(`${root}/../outside.json`)).toBeUndefined();
    expect(c.isFile(`${layers}/../../../../../outside.json`)).toBe(false);
    expect(c.isDir(tmp)).toBe(false);
    expect(c.list(tmp)).toEqual([]);
  });

  it("sibling-prefix escape", () => {
    const a = `${tmp}/a/conf`;
    const c = confinedFs(a);
    expect(c.readText(`${a}/wms/customers/x/layers/in.json`)).toBe("{}\n");
    expect(c.readText(`${a}/wms/customers/x/layers/sib.json`)).toBeUndefined();
    expect(c.isFile(`${a}/wms/customers/x/layers/sib.json`)).toBe(false);
    expect(c.isDir(`${a}/wms/customers/x/sibdir`)).toBe(false);
    expect(c.readText(`${a}2/secret.json`)).toBeUndefined();
    expect(c.list(`${a}/wms/customers/x`).map((e) => e.name)).toEqual(["layers"]);
  });

  it("include outside checkout is include-missing", () => {
    // From layers/, "../../../../outside.json" is one of the include candidates; with the
    // candidate rootPath/resources/layers it is <tmp>/outside.json, which exists.
    fs.mkdirSync(`${root}/wms/resources/layers`, { recursive: true });
    write(`${root}/wms/customers/x/products/p.json`, JSON.stringify({ title: "json:../../../../outside.json" }) + "\n");
    const outside = `${tmp}/outside.json`;
    const reads: string[] = [];
    const spy: Fs = {
      ...nodeFs,
      readText: (abs) => (reads.push(abs), nodeFs.readText(abs)),
      readBytes: (abs) => (reads.push(abs), nodeFs.readBytes!(abs)),
    };
    const isOutside = (p: string) => fs.existsSync(p) && fs.realpathSync.native(p) === outside;

    // Unconfined, the include resolves to the outside file (so the confinement is what stops it).
    const open = openCheckout(spy, root);
    const [p0] = listProducts(open, "wms");
    expect(validateProduct(open, p0).map((i) => i.code)).not.toContain("include-missing");
    expect(reads.some(isOutside)).toBe(true);

    reads.length = 0;
    const co = openCheckout(confinedFs(root, spy), root);
    const [p] = listProducts(co, "wms");
    expect(p.name).toBe("p");
    const issues = validateProduct(co, p);
    expect(issues.map((i) => i.code)).toContain("include-missing");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.filter(isOutside)).toEqual([]);
  });
});
