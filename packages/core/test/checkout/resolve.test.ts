// Spec §9 (c): resolving every product of the real checkout as the server does finds no broken
// include or reference (the old prototype reported 775), and every product file is found.
import * as path from "node:path";
import { expect, it } from "vitest";
import { buildCheckoutIndex, expandWmsLayers, listProducts, openCheckout, resolveProduct, validateProduct, type Issue, type RootKind } from "../../src/index.js";
import { nodeFs } from "../../src/node.js";
import { checkoutSuite, listFiles, rel } from "./setup.js";

const BROKEN_CODES = new Set(["include-missing", "include-cycle", "ref-missing"]);

/**
 * Genuinely broken includes or references in the checkout, verified by hand against the server
 * rules, as "<code> <file relative to the checkout> <JSON path>". None at present.
 */
const KNOWN_BROKEN: string[] = [];

/**
 * Independent oracle for listProducts: every regular file (or file symlink) below
 * customers/<c>/products passing looks_valid_filename (wms/Config.cpp). Like the server's
 * recursive_directory_iterator, symlinked directories below products/ are not descended into;
 * customers/<c> itself may be a symlink, as the server reaches it by path.
 */
function productFilesOnDisk(copy: string, root: RootKind): string[] {
  const out: string[] = [];
  for (const e of nodeFs.list(path.join(copy, root, "customers"))) {
    if (!e.isDir) continue;
    out.push(
      ...listFiles(path.join(copy, root, "customers", e.name, "products"), (n) => n.endsWith(".json") && !n.startsWith(".") && !n.endsWith("~"), false),
    );
  }
  return out;
}

checkoutSuite("whole checkout: resolution (§9 c)", (dir) => {
  it("finds every product file on disk", () => {
    const copy = dir();
    const co = openCheckout(nodeFs, copy);
    expect(co.roots).toEqual(["wms", "dali", "csection"]);
    const summary: string[] = [];
    for (const root of co.roots) {
      const found = listProducts(co, root).map((p) => p.file);
      const onDisk = productFilesOnDisk(copy, root);
      summary.push(`${root}: ${found.length} products, ${onDisk.length} product files on disk`);
      const missed = onDisk.filter((f) => !found.includes(f)).map((f) => rel(copy, f));
      const extra = found.filter((f) => !onDisk.includes(f)).map((f) => rel(copy, f));
      expect(missed, `${root} product files listProducts does not find`).toEqual([]);
      expect(extra, `${root} products that are not valid product files`).toEqual([]);
      expect(found.length).toBe(onDisk.length);
    }
    console.log(`products: ${summary.join("; ")}`);
  });

  it("resolves every product with no include-missing, include-cycle or ref-missing issue", () => {
    const copy = dir();
    const co = openCheckout(nodeFs, copy);
    const offenders: string[] = [];
    const report = (via: string, issues: Issue[]) => {
      for (const i of issues) {
        if (!BROKEN_CODES.has(i.code)) continue;
        const key = `${i.code} ${i.file ? rel(copy, i.file) : "?"} ${JSON.stringify(i.path ?? [])}`;
        if (KNOWN_BROKEN.includes(key)) continue;
        offenders.push(`${key} (${via}): ${i.message}`);
      }
    };
    const counts: string[] = [];
    let includes = 0;
    const onInclude = () => void includes++;
    for (const root of co.roots) {
      const products = listProducts(co, root);
      let layers = 0;
      for (const p of products) {
        report(`resolveProduct ${rel(copy, p.file)}`, resolveProduct(co, p, { onInclude }).issues);
        if (root === "wms") {
          const w = expandWmsLayers(co, p, { onInclude });
          report(`expandWmsLayers ${rel(copy, p.file)}`, w.issues);
          for (const l of w.layers) {
            layers++;
            report(`expandWmsLayers ${rel(copy, p.file)} variant ${l.index}`, l.issues);
          }
        }
      }
      counts.push(`${root}: ${products.length} products` + (root === "wms" ? `, ${layers} layers` : ""));
    }
    const unique = [...new Set(offenders)];
    console.log(`resolution: ${counts.join("; ")}; ${includes} includes resolved; ${unique.length} broken include/ref issues`);
    // The products really do use includes, so zero offenders is not zero work.
    expect(includes).toBeGreaterThan(1000);
    expect(unique, "broken includes or references").toEqual([]);
  });

  it("buildCheckoutIndex over the checkout", async () => {
    const co = openCheckout(nodeFs, dir());
    const t0 = Date.now();
    const idx = await buildCheckoutIndex(co, { pause: () => new Promise((r) => setImmediate(r)) });
    const ms = Date.now() - t0;
    let expected = 0;
    for (const root of co.roots) for (const p of listProducts(co, root)) expected += validateProduct(co, p).filter((i) => i.severity === "error").length;
    const problems = idx.problems();
    console.log(`checkout index built in ${ms} ms; ${problems.length} products with problems`);
    expect(idx.search("temperature").length).toBeGreaterThan(0);
    expect(problems.reduce((n, p) => n + p.errors, 0)).toBe(expected);
  }, 120_000);
});
