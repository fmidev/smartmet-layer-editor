import { describe, expect, it } from "vitest";
import { dedupeIssues } from "../src/util/issues.js";
import type { Issue } from "../src/types.js";

describe("dedupeIssues", () => {
  it("keeps the first issue per (code, file, path, message); severity, line and offset are not in the key", () => {
    const a: Issue = { severity: "error", code: "x", message: "one", file: "f", path: [1] };
    const a2: Issue = { severity: "warning", code: "x", message: "one", file: "f", path: [1], line: 3, offset: 9 };
    const b: Issue = { severity: "error", code: "x", message: "two", file: "f", path: [1] };
    const b2: Issue = { severity: "error", code: "x", message: "two", file: "f", path: ["1"] };
    const c: Issue = { severity: "info", code: "u", message: "class a", file: "f.css" };
    const d: Issue = { severity: "info", code: "u", message: "class b", file: "f.css" };
    expect(dedupeIssues([a, a2, b, b2, c, d, c])).toEqual([a, b, b2, c, d]);
  });
});
