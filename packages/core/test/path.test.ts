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
