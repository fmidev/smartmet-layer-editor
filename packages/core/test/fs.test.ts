import { describe, expect, it } from "vitest";
import * as realFs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { memFs, nodeFs, type Fs } from "../src/fs.js";
import { fixture } from "./fixtures.js";

const layout = { "a/b.json": "{}", "a/c/d.txt": "hi", "z.txt": "z" };

function check(fs: Fs, root: string) {
  expect(fs.readText(`${root}/a/b.json`)).toBe("{}");
  expect(fs.readText(`${root}/missing`)).toBeUndefined();
  expect(fs.readText(`${root}/a`)).toBeUndefined();
  expect(fs.isFile(`${root}/a/b.json`)).toBe(true);
  expect(fs.isFile(`${root}/a`)).toBe(false);
  expect(fs.isDir(`${root}/a`)).toBe(true);
  expect(fs.isDir(`${root}/a/b.json`)).toBe(false);
  expect(fs.list(`${root}/a`)).toEqual([
    { name: "b.json", isDir: false },
    { name: "c", isDir: true },
  ]);
  expect(fs.list(`${root}/nope`)).toEqual([]);
}

describe("memFs", () => {
  it("answers queries", () => {
    const files = Object.fromEntries(Object.entries(layout).map(([k, v]) => [`/conf/${k}`, v]));
    check(memFs(files), "/conf");
    expect(memFs(files).readText("/conf/constructor")).toBeUndefined();
  });
  it("collapses repeated slashes like a POSIX path lookup", () => {
    const fs = memFs({ "/conf/a/b.json": "x" });
    expect(fs.isFile("/conf/a//b.json")).toBe(true);
    expect(fs.readText("//conf//a/b.json")).toBe("x");
    expect(fs.isDir("/conf//a/")).toBe(true);
    expect(fs.list("/conf//a").map((e) => e.name)).toEqual(["b.json"]);
  });
});

describe("nodeFs", () => {
  it("answers the same on a temp dir", () => {
    const root = realFs.mkdtempSync(path.join(os.tmpdir(), "wms-fs-"));
    try {
      for (const [k, v] of Object.entries(layout)) {
        const p = path.join(root, k);
        realFs.mkdirSync(path.dirname(p), { recursive: true });
        realFs.writeFileSync(p, v);
      }
      check(nodeFs, root);
    } finally {
      realFs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("fixture", () => {
  it("roots at /conf and serialises objects", () => {
    const { fs, root } = fixture({ "x.json": { a: 1 }, "y.txt": "t" });
    expect(root).toBe("/conf");
    expect(fs.readText("/conf/x.json")).toBe('{\n  "a": 1\n}\n');
    expect(fs.readText("/conf/y.txt")).toBe("t");
  });
});
