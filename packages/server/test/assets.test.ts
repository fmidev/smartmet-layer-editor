import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { assetDir, checkNodeVersion } from "../src/assets.js";

describe("asset directories", () => {
  it("a directory next to the bundle wins; else the source layout", () => {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), "slayer-assets-"));
    const here = path.join(top, "share");
    fs.mkdirSync(here);
    expect(assetDir(here, "ui", "../dev/ui")).toBe(path.join(top, "dev/ui"));
    fs.mkdirSync(path.join(here, "ui"));
    expect(assetDir(here, "ui", "../dev/ui")).toBe(path.join(here, "ui"));
  });
});

describe("node version", () => {
  it("22 or newer passes; older gives a clear message", () => {
    expect(checkNodeVersion("22.12.0")).toBeUndefined();
    expect(checkNodeVersion("24.1.0")).toBeUndefined();
    expect(checkNodeVersion("20.18.1")).toBe("smartmet-layer-editor needs Node.js 22 or newer, this is 20.18.1 (on EL8/EL9: dnf module enable nodejs:22)");
  });
});
