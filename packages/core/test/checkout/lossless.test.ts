// Spec §9 (a): reading and saving without a change never alters a byte.
//
// Coverage: every *.json and every *.css file under wms, dali, csection and resources; every
// scalar leaf of every JSON file; every class rule with a `fill` of every CSS file. No sampling
// is needed: the whole suite runs in well under the 3-minute budget (see task-13 report).
import * as fs from "node:fs";
import postcss from "postcss";
import { expect, it } from "vitest";
import { applyCssEdits, applyJsonEdits, parseCssDoc, parseJsonDoc } from "../../src/index.js";
import { getNodeValue } from "jsonc-parser";
import type { JsonValue } from "../../src/types.js";
import { checkoutSuite, dataFiles, rel, scalarLeaves } from "./setup.js";

/** Files jsoncpp also rejects (none in the current checkout). */
const EXPECTED_SYNTAX_ERRORS: string[] = [];

checkoutSuite("whole checkout: lossless round trip (§9 a)", (dir) => {
  it("parses every JSON file and setting any scalar leaf to its own value changes nothing", () => {
    const copy = dir();
    const files = dataFiles(copy, ".json");
    expect(files.length).toBeGreaterThan(1000);
    const syntax: string[] = [];
    const changed: string[] = [];
    const refused: string[] = [];
    const dupRefusals: string[] = [];
    let leaves = 0;
    for (const f of files) {
      const text = fs.readFileSync(f, "utf8");
      const doc = parseJsonDoc(text, f);
      if (doc.issues.some((i) => i.code === "json-syntax") || !doc.tree) {
        syntax.push(rel(copy, f));
        continue;
      }
      for (const leaf of scalarLeaves(doc.tree)) {
        leaves++;
        const value = getNodeValue(leaf.node) as JsonValue;
        const r = applyJsonEdits(text, [{ op: "set", path: leaf.path, value }]);
        const where = `${rel(copy, f)} ${JSON.stringify(leaf.path)}`;
        if (!r.ok) {
          // A path through a duplicated key is ambiguous: refusing it is the specified behaviour.
          if (leaf.viaDuplicateKey && r.reason.startsWith("duplicate key")) dupRefusals.push(where);
          else refused.push(`${where}: ${r.reason}`);
        } else if (r.changed || r.text !== text) changed.push(where);
      }
    }
    console.log(
      `lossless JSON: ${files.length} files, ${leaves} scalar leaves, ${dupRefusals.length} leaves behind duplicate keys refused` +
        (dupRefusals.length ? `:\n  ${dupRefusals.join("\n  ")}` : ""),
    );
    expect(syntax, "files with json-syntax issues").toEqual(EXPECTED_SYNTAX_ERRORS);
    expect(changed, "leaves whose same-value set changed the text").toEqual([]);
    expect(refused, "leaves whose same-value set was refused").toEqual([]);
  });

  it("round-trips every CSS file through postcss and setting any class rule's fill to itself changes nothing", () => {
    const copy = dir();
    const files = dataFiles(copy, ".css");
    expect(files.length).toBeGreaterThan(100);
    const notLossless: string[] = [];
    const cssSyntax: string[] = [];
    const changed: string[] = [];
    const refused: string[] = [];
    const ambiguous: string[] = [];
    let rules = 0;
    for (const f of files) {
      const text = fs.readFileSync(f, "utf8");
      let printed: string | undefined;
      try {
        printed = postcss.parse(text, { from: undefined }).toString();
      } catch {
        printed = undefined;
      }
      if (printed !== text) notLossless.push(rel(copy, f));
      const doc = parseCssDoc(text, f);
      if (doc.issues.length) {
        cssSyntax.push(`${rel(copy, f)}: ${doc.issues.map((i) => i.message).join("; ")}`);
        continue;
      }
      const classCount = new Map<string, number>();
      for (const r of doc.rules) if (r.className) classCount.set(r.className, (classCount.get(r.className) ?? 0) + 1);
      for (const r of doc.rules) {
        if (!r.className || r.decls.fill === undefined) continue;
        rules++;
        const res = applyCssEdits(text, [{ op: "setDecl", className: r.className, prop: "fill", value: r.decls.fill }]);
        const where = `${rel(copy, f)} .${r.className} (line ${r.line})`;
        if (!res.ok) {
          // Several top-level rules for one class: an edit is ambiguous and refused by design.
          if (classCount.get(r.className)! > 1 && res.reason === "ambiguous rule") ambiguous.push(where);
          else refused.push(`${where}: ${res.reason}`);
        } else if (res.changed || res.text !== text) changed.push(where);
      }
    }
    console.log(`lossless CSS: ${files.length} files, ${rules} class rules with fill, ${ambiguous.length} refused as duplicated class rules`);
    expect(notLossless, "CSS files postcss does not print back byte-for-byte").toEqual([]);
    expect(cssSyntax, "CSS files with syntax errors").toEqual([]);
    expect(changed, "rules whose same-value fill set changed the text").toEqual([]);
    expect(refused, "rules whose same-value fill set was refused").toEqual([]);
  });
});
