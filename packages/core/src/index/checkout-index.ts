import type { Issue, IssueCode } from "../types.js";
import type { RNode } from "../resolve/rnode.js";
import { listCustomers, listLayerFiles, listProducts, listResourceFiles, type Checkout, type ProductRef } from "../tree/tree.js";
import { createUsageBuilder, type UsageIndex } from "../usage/usage.js";
import { validateProduct } from "../validate/validate.js";
import { searchHits, type SearchHit } from "./search.js";

export type { SearchField, SearchHit } from "./search.js";

export interface ProductProblems {
  product: ProductRef;
  errors: number;
  warnings: number;
  infos: number;
  codes: Partial<Record<IssueCode, number>>;
  /** set when indexing the product threw (counted as one "index-failed" error) */
  failure?: string;
}

export interface CheckoutIndex {
  usage: UsageIndex;
  search(query: string, limit?: number): SearchHit[];
  /** products with at least one error or warning, listProducts order per root */
  problems(): ProductProblems[];
  /** by product file (absolute) */
  problemsOf(file: string): ProductProblems | undefined;
}

const SEARCHED_MEMBERS = new Set(["qid", "parameter", "producer"]);

/** Every string value of members named qid, parameter or producer, as [member, value]. */
function searchedValues(trees: RNode[]): [string, string][] {
  const out: [string, string][] = [];
  const walk = (n: RNode) => {
    if (n.kind === "array") n.items.forEach(walk);
    else if (n.kind === "object")
      for (const [k, v] of n.entries) {
        if (SEARCHED_MEMBERS.has(k) && v.kind === "scalar" && typeof v.value === "string") out.push([k, v.value]);
        else walk(v);
      }
  };
  trees.forEach(walk);
  return out;
}

/**
 * One pass over the checkout: usage (createUsageBuilder), search data and validation counts per
 * product, then the duplicate groups (every data file hashed). Awaits `pause` after every `batch`
 * products or files (default 10) so a server can stay responsive. A product whose indexing throws
 * is recorded as failed (ProductProblems.failure) and the build goes on.
 */
export async function buildCheckoutIndex(
  co: Checkout,
  opts: { pause?: () => Promise<void>; batch?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<CheckoutIndex> {
  const batch = Math.max(1, opts.batch ?? 10);
  const rel = (f: string) => (f.startsWith(co.path + "/") ? f.slice(co.path.length + 1) : f);
  const builder = createUsageBuilder(co);
  const hits: SearchHit[] = [];
  const problems = new Map<string, ProductProblems>();
  const ordered: ProductProblems[] = [];

  const lists = co.roots.map((root) => ({ root, products: listProducts(co, root) }));
  const total = lists.reduce((n, l) => n + l.products.length, 0);

  for (const root of co.roots) {
    for (const customer of listCustomers(co, root)) {
      hits.push({ kind: "customer", root, customer, label: `${root}/${customer}`, field: "customer", value: customer });
      for (const f of listLayerFiles(co, root, customer)) hits.push(fileHit(root, customer, f));
    }
    for (const f of listResourceFiles(co, root)) hits.push(fileHit(root, "", f));
  }
  function fileHit(root: SearchHit["root"], customer: string, f: string): SearchHit {
    return { kind: "file", root, customer, file: f, label: rel(f), field: "file", value: rel(f) };
  }

  let done = 0;
  for (const { root, products } of lists) {
    for (const p of products) {
      const pp: ProductProblems = { product: p, errors: 0, warnings: 0, infos: 0, codes: {} };
      let issues: Issue[];
      try {
        const { roots, layerNames } = builder.addProduct(p);

        const label = `${root}/${p.customer}/${p.name}`;
        const seen = new Set<string>();
        const add = (field: SearchHit["field"], value: string) => {
          const key = `${field}\0${value}`;
          if (seen.has(key)) return;
          seen.add(key);
          hits.push({ kind: "product", root, customer: p.customer, file: p.file, label, field, value });
        };
        add("customer", p.customer);
        add("path", p.name);
        for (const n of layerNames) add("layerName", n);
        for (const [member, value] of searchedValues(roots)) add(member as SearchHit["field"], value);

        issues = validateProduct(co, p);
      } catch (err) {
        // One product must not take the whole index down: record it and go on.
        const message = `Indexing this product failed: ${err instanceof Error ? err.message : String(err)}`;
        issues = [{ severity: "error", code: "index-failed", message, file: p.file }];
        pp.failure = message;
      }
      for (const i of issues) {
        if (i.severity === "error") pp.errors++;
        else if (i.severity === "warning") pp.warnings++;
        else pp.infos++;
        pp.codes[i.code] = (pp.codes[i.code] ?? 0) + 1;
      }
      if (pp.errors + pp.warnings > 0) {
        problems.set(p.file, pp);
        ordered.push(pp);
      }

      opts.onProgress?.(++done, total);
      if (done % batch === 0) await opts.pause?.();
    }
  }

  // Duplicate groups are part of the index, so no request hashes the checkout later.
  await builder.hashAll({ pause: opts.pause, batch });

  return {
    usage: builder.finish(),
    search: (query, limit) => searchHits(hits, query, limit),
    problems: () => [...ordered],
    problemsOf: (file) => problems.get(file),
  };
}
