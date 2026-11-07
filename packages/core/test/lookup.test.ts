import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { resolveFilePath, resolveJsonInclude, resolveSvgPath } from "../src/resolve/lookup.js";

const R = "/conf/wms";
describe("resolveJsonInclude", () => {
  const L = `${R}/customers/fmi/layers`;
  it("customer layers hit", () => {
    const { fs } = fixture({ "wms/customers/fmi/layers/x.json": "{}", "wms/x.json": "{}" });
    expect(resolveJsonInclude(fs, R, L, "x.json").file).toBe(`${L}/x.json`);
  });
  it("fallback to root", () => {
    const { fs } = fixture({ "wms/x.json": "{}" });
    expect(resolveJsonInclude(fs, R, L, "x.json").file).toBe(`${R}/x.json`);
  });
  it("resources/layers then resources", () => {
    let { fs } = fixture({ "wms/resources/layers/isobands/t.json": "{}", "wms/resources/isobands/t.json": "{}" });
    expect(resolveJsonInclude(fs, R, L, "isobands/t.json").file).toBe(`${R}/resources/layers/isobands/t.json`);
    ({ fs } = fixture({ "wms/resources/isobands/t.json": "{}" }));
    expect(resolveJsonInclude(fs, R, L, "isobands/t.json").file).toBe(`${R}/resources/isobands/t.json`);
  });
  it("absolute skips customer dir", () => {
    const { fs } = fixture({ "wms/customers/fmi/layers/isobands/t.json": "{}", "wms/resources/isobands/t.json": "{}" });
    expect(resolveJsonInclude(fs, R, L, "/isobands/t.json").file).toBe(`${R}/resources/isobands/t.json`);
  });
  it("missing", () => {
    const { fs } = fixture({});
    expect(resolveJsonInclude(fs, R, L, "nope.json").file).toBeUndefined();
  });
  it("tested lists the server's raw candidates; file has repeated slashes collapsed", () => {
    const { fs } = fixture({ "wms/resources/isobands/t.json": "{}" });
    const r = resolveJsonInclude(fs, R, L + "/", "isobands/t.json");
    expect(r.file).toBe(`${R}/resources/isobands/t.json`);
    expect(r.tested).toEqual([
      `${L}//isobands/t.json`,
      `${R}/isobands/t.json`,
      `${R}/resources/layers/isobands/t.json`,
      `${R}/resources/isobands/t.json`,
    ]);
    const hit = resolveJsonInclude(fixture({ "wms/customers/fmi/layers/x.json": "{}" }).fs, R, L + "/", "x.json");
    expect(hit).toEqual({ file: `${L}/x.json`, tested: [`${L}//x.json`] });
    expect(resolveJsonInclude(fixture({}).fs, R, L, "/nope.json")).toEqual({
      file: undefined,
      tested: [`${R}/nope.json`, `${R}/resources/layers/nope.json`, `${R}/resources/nope.json`],
    });
  });
});

describe("resolveFilePath", () => {
  it("relative hit in customer dir", () => {
    const { fs } = fixture({ "wms/customers/fmi/layers/a.css": "" });
    expect(resolveFilePath(fs, R, "fmi", "/layers/", "a.css")).toEqual({
      file: `${R}/customers/fmi/layers/a.css`,
      tested: [`${R}/customers/fmi/layers/a.css`],
    });
  });
  it("layers full chain, all missing", () => {
    const { fs } = fixture({});
    expect(resolveFilePath(fs, R, "fmi", "/layers/", "a.css")).toEqual({
      file: undefined,
      tested: [
        `${R}/customers/fmi/layers/a.css`,
        `${R}/a.css`,
        `${R}/resources/layers/layers//a.css`,
        `${R}/resources/layers//a.css`,
        `${R}/resources/a.css`,
      ],
    });
  });
  it("duplicates in tested when an earlier candidate exists (server quirk)", () => {
    const { fs } = fixture({ "wms/resources/layers/layers//a.css": "" });
    const r = resolveFilePath(fs, R, "fmi", "/layers/", "a.css");
    expect(r.file).toBe(`${R}/resources/layers/layers/a.css`);
    expect(r.tested.slice(2)).toEqual(Array(3).fill(`${R}/resources/layers/layers//a.css`));
  });
  it("resources/subDir hit", () => {
    const { fs } = fixture({ "wms/resources/layers//a.css": "" });
    const r = resolveFilePath(fs, R, "fmi", "/layers/", "a.css");
    expect(r.file).toBe(`${R}/resources/layers/a.css`);
    expect(r.tested.at(-1)).toBe(`${R}/resources/layers//a.css`);
  });
  it("filters special case", () => {
    const { fs } = fixture({ "wms/resources/filters/f.svg": "" });
    expect(resolveFilePath(fs, R, "fmi", "/filters/", "f.svg")).toEqual({
      file: `${R}/resources/filters/f.svg`,
      tested: [`${R}/customers/fmi/filters/f.svg`, `${R}/f.svg`, `${R}/resources/filters/f.svg`],
    });
  });
  it("filters all missing ends at resources/filters", () => {
    const r = resolveFilePath(fixture({}).fs, R, "fmi", "/filters/", "f.svg");
    expect(r.file).toBeUndefined();
    expect(r.tested).toEqual([`${R}/customers/fmi/filters/f.svg`, `${R}/f.svg`, `${R}/resources/filters/f.svg`]);
  });
  it("attack names: no file, nothing tested past the throw", () => {
    const { fs } = fixture({});
    expect(resolveFilePath(fs, R, "..", "/layers/", "a.css")).toEqual({ file: undefined, tested: [], rejected: true });
    expect(resolveFilePath(fs, R, "fmi", "/layers/", "x/../a.css")).toEqual({ file: undefined, tested: [], rejected: true });
    expect(resolveFilePath(fs, R, "fmi", "/layers/", "/../a.css")).toEqual({ file: undefined, tested: [], rejected: true });
    // customer is unused for absolute names
    expect(resolveFilePath(fs, R, "..", "/layers/", "/a.css").tested[0]).toBe(`${R}/a.css`);
  });
  it("absolute name", () => {
    const { fs } = fixture({});
    expect(resolveFilePath(fs, R, "fmi", "/symbols/", "/s.svg").tested).toEqual([
      `${R}/s.svg`,
      `${R}/resources/layers/symbols//s.svg`,
      `${R}/resources/symbols//s.svg`,
      `${R}/resources/s.svg`,
    ]);
  });
});

describe("resolveSvgPath", () => {
  it("prefers name.svg", () => {
    const { fs } = fixture({ "wms/customers/fmi/symbols/s.svg": "", "wms/customers/fmi/symbols/s": "" });
    expect(resolveSvgPath(fs, R, "fmi", "/symbols/", "s").file).toBe(`${R}/customers/fmi/symbols/s.svg`);
  });
  it("falls back to extensionless", () => {
    const { fs } = fixture({ "wms/customers/fmi/symbols/s": "" });
    const r = resolveSvgPath(fs, R, "fmi", "/symbols/", "s");
    expect(r.file).toBe(`${R}/customers/fmi/symbols/s`);
    expect(r.tested[0]).toBe(`${R}/customers/fmi/symbols/s.svg`);
  });
  it("full tested array on fallback", () => {
    const { fs } = fixture({ "wms/customers/fmi/symbols/s": "" });
    expect(resolveSvgPath(fs, R, "fmi", "/symbols/", "s").tested).toEqual([
      `${R}/customers/fmi/symbols/s.svg`,
      `${R}/s.svg`,
      `${R}/resources/layers/symbols//s.svg`,
      `${R}/resources/symbols//s.svg`,
      `${R}/resources/s.svg`,
      `${R}/customers/fmi/symbols/s`,
    ]);
  });
  it("empty customer or name returns early", () => {
    const { fs } = fixture({});
    expect(resolveSvgPath(fs, R, "", "/symbols/", "s")).toEqual({ file: undefined, tested: [] });
    expect(resolveSvgPath(fs, R, "fmi", "/symbols/", "")).toEqual({ file: undefined, tested: [] });
  });
  it("attack names yield no file", () => {
    const { fs } = fixture({});
    expect(resolveSvgPath(fs, R, "fmi", "/symbols/", "../s")).toEqual({ file: undefined, tested: [], rejected: true });
  });
  it("file has repeated slashes collapsed, tested is exact", () => {
    const { fs } = fixture({ "wms/resources/symbols/s.svg": "" });
    const r = resolveSvgPath(fs, R, "fmi", "/symbols/", "s");
    expect(r.file).toBe(`${R}/resources/symbols/s.svg`);
    expect(r.tested.at(-1)).toBe(`${R}/resources/symbols//s.svg`);
  });
  it("missing", () => {
    expect(resolveSvgPath(fixture({}).fs, R, "fmi", "/symbols/", "s").file).toBeUndefined();
  });
});
