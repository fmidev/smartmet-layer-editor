// Spec §9(d): the refactoring planners and the equivalence proof on the real checkout's largest
// groups (top 20 per kind). Read-only: plans are proven on an overlay, nothing is written. The
// counts and the refusal / failure reasons are logged for the phase notes.
import { expect, it } from "vitest";
import {
  analyseDuplication,
  buildCheckoutIndex,
  openCheckout,
  planConsolidate,
  planExtractInclude,
  planMergeIntoVariants,
  planUseInclude,
  proveEquivalent,
  type Checkout,
  type PlanResult,
} from "../../src/index.js";
import { nodeFs } from "../../src/node.js";
import { checkoutSuite } from "./setup.js";

const TOP = 20;

interface Tally {
  proven: number;
  refused: Map<string, number>;
  failed: Map<string, number>;
  checked: number;
}

/** Short form of a reason: paths and quoted names elided so equal causes count together. */
const gist = (s: string) =>
  s
    .replace(/[\w./-]+\.(json|css)/g, "<file>")
    .replace(/`[^`]*`/g, "`…`")
    .replace(/"[^"]*"/g, '"…"')
    .slice(0, 160);

function run(co: Checkout, plans: (() => PlanResult)[]): Tally {
  const t: Tally = { proven: 0, refused: new Map(), failed: new Map(), checked: 0 };
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const make of plans) {
    const r = make();
    if (!r.ok) {
      bump(t.refused, gist(r.reason));
      continue;
    }
    const proof = proveEquivalent(co, r.plan);
    t.checked += proof.checked;
    if (proof.ok) t.proven++;
    else {
      const d = proof.differences[0];
      bump(t.failed, `${d.what}: ${gist(d.detail)}`);
    }
  }
  return t;
}

const show = (name: string, n: number, t: Tally) =>
  [
    `${name}: ${t.proven}/${n} proven (${t.checked} layers checked), ${[...t.refused.values()].reduce((a, b) => a + b, 0)} refused, ${[...t.failed.values()].reduce((a, b) => a + b, 0)} failed`,
    ...[...t.refused].sort((a, b) => b[1] - a[1]).map(([k, v]) => `  refused ${v}x: ${k}`),
    ...[...t.failed].sort((a, b) => b[1] - a[1]).map(([k, v]) => `  failed ${v}x: ${k}`),
  ].join("\n");

checkoutSuite("whole checkout: refactoring planners and proof (§9 d)", (dir) => {
  it("plans and proves the top groups of each kind without writing", async () => {
    const co = openCheckout(nodeFs, dir());
    const index = await buildCheckoutIndex(co);
    const r = await analyseDuplication(co, index.usage);

    const files = r.files.slice(0, TOP);
    const withInclude = [...r.includeMatches].slice(0, TOP);
    const blocks = r.blocks.filter((b) => b.existingInclude === undefined).slice(0, TOP);
    const variants = r.variants.slice(0, TOP);

    const t0 = performance.now();
    const consolidate = run(co, files.map((g) => () => planConsolidate(co, g)));
    const use = run(co, withInclude.map(([file, ms]) => () => planUseInclude(co, { file, path: ms[0].path }, ms[0].include)));
    const extract = run(
      co,
      blocks.map((b, i) => () => {
        const first = b.occurrences[0].file;
        const m = /^(.*\/(wms|dali|csection))\/customers\/([^/]+)\//.exec(first)!;
        const customers = new Set(b.occurrences.map((o) => /\/customers\/([^/]+)\//.exec(o.file)![1]));
        const dir = customers.size === 1 ? `${m[1]}/customers/${m[3]}/layers` : `${m[1]}/resources/layers`;
        return planExtractInclude(co, b.occurrences, `${dir}/slayer-extracted/block-${i}.json`);
      }),
    );
    const merge = run(co, variants.map((g) => () => planMergeIntoVariants(co, g)));
    // Most of the largest groups are legends without a title; the largest groups with titles:
    const titled = r.variants
      .filter((g) => {
        const m = planMergeIntoVariants(co, g);
        return m.ok || !m.reason.includes("has no title");
      })
      .slice(0, TOP);
    const mergeTitled = run(co, titled.map((g) => () => planMergeIntoVariants(co, g)));
    const seconds = (performance.now() - t0) / 1000;
    console.log(
      [
        `planning and proving: ${seconds.toFixed(1)} s`,
        show("consolidate", files.length, consolidate),
        show("use-include", withInclude.length, use),
        show("extract-include", blocks.length, extract),
        show("merge-variants", variants.length, merge),
        show("merge-variants, groups with titles", titled.length, mergeTitled),
      ].join("\n"),
    );
    expect(consolidate.proven + use.proven + extract.proven + merge.proven).toBeGreaterThan(0);
  });
});
