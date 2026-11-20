import { describe, expect, it } from "vitest";
import { dedupeIssues } from "../src/util/issues.js";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Issue, IssueCode } from "../src/types.js";

describe("dedupeIssues", () => {
  it("keeps the first issue per (code, file, path, message); severity, line and offset are not in the key", () => {
    const a: Issue = { severity: "error", code: "ref-missing", message: "one", file: "f", path: [1] };
    const a2: Issue = { severity: "warning", code: "ref-missing", message: "one", file: "f", path: [1], line: 3, offset: 9 };
    const b: Issue = { severity: "error", code: "ref-missing", message: "two", file: "f", path: [1] };
    const b2: Issue = { severity: "error", code: "ref-missing", message: "two", file: "f", path: ["1"] };
    const c: Issue = { severity: "info", code: "scale-css-unused", message: "class a", file: "f.css" };
    const d: Issue = { severity: "info", code: "scale-css-unused", message: "class b", file: "f.css" };
    expect(dedupeIssues([a, a2, b, b2, c, d, c])).toEqual([a, b, b2, c, d]);
  });
});

describe("IssueCode", () => {
  // Record<IssueCode, true> makes the compiler check that this list is the whole union.
  const ALL: Record<IssueCode, true> = {
    "file-missing": true,
    "file-not-utf8": true,
    "json-syntax": true,
    "trailing-comma": true,
    "css-syntax": true,
    "include-missing": true,
    "include-cycle": true,
    "ref-missing": true,
    "qid-invalid": true,
    "subst-matches-qid": true,
    "subst-not-object": true,
    "subst-upward-path": true,
    "variants-not-array": true,
    "variant-not-object": true,
    "variant-no-name": true,
    "variant-no-title": true,
    "variant-key-unmatched": true,
    "variant-failed": true,
    "css-missing": true,
    "svg-missing": true,
    "id-missing": true,
    "path-rejected": true,
    "style-qid-unmatched": true,
    "style-aborted": true,
    "index-failed": true,
    "scale-inverted": true,
    "scale-gap": true,
    "scale-overlap": true,
    "scale-duplicate-qid": true,
    "scale-class-missing": true,
    "scale-css-unused": true,
    "css-duplicate-class": true,
    "schema-unknown-setting": true,
    "schema-type": true,
    "schema-value": true,
    "smoothing-no-effect": true,
    "smoothing-grid": true,
    "grid-unsupported": true,
    "querydata-unsupported": true,
    "gridding-invalid": true,
    "gridding-advice": true,
    "gridded-variant-unknown": true,
    "gridded-parameter-unknown": true,
    "gridded-layer-type": true,
    "gridded-range": true,
  };

  it("lists exactly the codes the sources report", () => {
    const src = path.join(import.meta.dirname, "../src");
    const used = new Set<string>();
    for (const f of fs.readdirSync(src, { recursive: true, encoding: "utf8" })) {
      if (!f.endsWith(".ts")) continue;
      for (const m of fs.readFileSync(path.join(src, f), "utf8").matchAll(/\bcode: "([a-z0-9-]+)"/g)) used.add(m[1]);
    }
    expect([...used].sort()).toEqual(Object.keys(ALL).sort());
  });
});
