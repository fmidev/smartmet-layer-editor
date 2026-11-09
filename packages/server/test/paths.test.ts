import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openCheckout, type Checkout } from "@smartmet-layer-editor/core";
import { nodeFs } from "@smartmet-layer-editor/core/node";
import { toAbs, toRel } from "../src/paths.js";

let tmp: string;
let co: Checkout;

beforeAll(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-paths-")));
  fs.mkdirSync(`${tmp}/wms/customers/fmi/products`, { recursive: true });
  fs.mkdirSync(`${tmp}/dali`);
  fs.mkdirSync(`${tmp}/.git`);
  fs.mkdirSync(`${tmp}/node_modules`);
  co = openCheckout(nodeFs, tmp);
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("toAbs / toRel", () => {
  it("toAbs rejects traversal", () => {
    expect(co.roots).toEqual(["wms", "dali"]);
    for (const rel of ["", "/wms/x", "wms/../x", "wms/./x", "wms//x", "wms\\x", "wms/x\0", ".git/config", "node_modules/x", "wms/", "..", "csection/x"])
      expect(toAbs(co, rel), JSON.stringify(rel)).toBeUndefined();
    expect(toAbs(co, "wms")).toBe(`${tmp}/wms`);
    expect(toAbs(co, "dali/customers")).toBe(`${tmp}/dali/customers`);
  });

  it("toAbs accepts unusual names", () => {
    const rel = "wms/customers/fmi/products/ä ×#%?+.json";
    const abs = toAbs(co, rel);
    expect(abs).toBe(`${tmp}/${rel}`);
    expect(toRel(co, abs!)).toBe(rel);
  });

  it("toRel normalises", () => {
    expect(toRel(co, `${tmp}/wms/customers/fmi/layers/../../shared/x.json`)).toBe("wms/customers/shared/x.json");
    expect(toRel(co, `${tmp}/wms//a`)).toBe("wms/a");
    expect(toRel(co, `${tmp}/wms/./a/`)).toBe("wms/a");
    const rel = toRel(co, `${tmp}/wms/customers/fmi/layers//../x.json`);
    expect(rel).toBe("wms/customers/fmi/x.json");
    expect(toAbs(co, rel)).toBe(`${tmp}/wms/customers/fmi/x.json`);
  });

  it("toRel throws outside the checkout", () => {
    expect(() => toRel(co, `${tmp}/wms/../../etc/x`)).toThrow();
    expect(() => toRel(co, `${tmp}/wms/..`)).toThrow();
    expect(() => toRel(co, `${tmp}/wms/../../${path.basename(tmp)}2/x`)).toThrow();
    expect(() => toRel(co, `${tmp}2/wms/x`)).toThrow();
    expect(() => toRel(co, "/etc/passwd")).toThrow();
    expect(() => toRel(co, tmp)).toThrow();
  });
});
