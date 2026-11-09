import { describe, expect, it } from "vitest";
import { normPath } from "../src/util/path.js";

describe("normPath", () => {
  it("collapses repeated slashes and nothing else", () => {
    expect(normPath("/a//b///c")).toBe("/a/b/c");
    expect(normPath("//a/")).toBe("/a/");
    expect(normPath("a/./b/../c")).toBe("a/./b/../c");
    expect(normPath("")).toBe("");
  });
});

describe("normalizePath", () => {
  it("resolves . and .. lexically", async () => {
    const { normalizePath } = await import("../src/util/path.js");
    expect(normalizePath("/a/b/../c/./d.json")).toBe("/a/c/d.json");
    expect(normalizePath("/a//b/")).toBe("/a/b");
    expect(normalizePath("/../a")).toBe("/a");
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("a/../../b")).toBe("../b");
    expect(normalizePath("")).toBe(".");
  });
});
