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
  probeIndex,
  proveEquivalent,
  type Checkout,
  type PlanResult,
  type ProbeIndex,
} from "../../src/index.js";
import { nodeFs } from "../../src/node.js";
import { checkoutSuite } from "./setup.js";

const TOP = 20;

interface Tally {
  proven: number;
  refused: Map<string, number>;
  failed: Map<string, number>;
  checked: number;
  /** milliseconds per proof */
  proofMs: number[];
}

/** Short form of a reason: paths and quoted names elided so equal causes count together. */
const gist = (s: string) =>
  s
    .replace(/[\w./-]+\.(json|css)/g, "<file>")
    .replace(/`[^`]*`/g, "`…`")
    .replace(/"[^"]*"/g, '"…"')
    .slice(0, 160);

function run(co: Checkout, probes: ProbeIndex, plans: (() => PlanResult)[]): Tally {
  const t: Tally = { proven: 0, refused: new Map(), failed: new Map(), checked: 0, proofMs: [] };
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const make of plans) {
    const r = make();
    if (!r.ok) {
      bump(t.refused, gist(r.reason));
      continue;
    }
    const t0 = performance.now();
    const proof = proveEquivalent(co, r.plan, { probes });
    t.proofMs.push(performance.now() - t0);
    t.checked += proof.checked;
    if (proof.ok) t.proven++;
    else {
      const d = proof.differences[0];
      bump(t.failed, `${d.what}: ${gist(d.detail)}`);
    }
  }
  return t;
}

const median = (xs: number[]) => (xs.length === 0 ? 0 : [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]);

const show = (name: string, n: number, t: Tally) =>
  [
    `${name}: ${t.proven}/${n} proven (${t.checked} layers checked, median proof ${median(t.proofMs).toFixed(0)} ms), ${[...t.refused.values()].reduce((a, b) => a + b, 0)} refused, ${[...t.failed.values()].reduce((a, b) => a + b, 0)} failed`,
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

    const tp = performance.now();
    const probes = await probeIndex(co, { pause: async () => {} });
    const probeSeconds = (performance.now() - tp) / 1000;

    const t0 = performance.now();
    const times: number[] = [];
    const lap = (() => {
      let t = t0;
      return () => {
        const n = performance.now();
        times.push((n - t) / 1000);
        t = n;
      };
    })();
    const consolidate = run(co, probes, files.map((g) => () => planConsolidate(co, g, { probes })));
    lap();
    const use = run(co, probes, withInclude.map(([file, ms]) => () => planUseInclude(co, { file, path: ms[0].path }, ms[0].include)));
    lap();
    const extract = run(
      co,
      probes,
      blocks.map((b, i) => () => {
        const first = b.occurrences[0].file;
        const m = /^(.*\/(wms|dali|csection))\/customers\/([^/]+)\//.exec(first)!;
        const customers = new Set(b.occurrences.map((o) => /\/customers\/([^/]+)\//.exec(o.file)![1]));
        const dir = customers.size === 1 ? `${m[1]}/customers/${m[3]}/layers` : `${m[1]}/resources/layers`;
        return planExtractInclude(co, b.occurrences, `${dir}/slayer-extracted/block-${i}.json`);
      }),
    );
    lap();
    const merge = run(co, probes, variants.map((g) => () => planMergeIntoVariants(co, g)));
    lap();
    const mergeAll = run(co, probes, r.variants.map((g) => () => planMergeIntoVariants(co, g)));
    const seconds = (performance.now() - t0) / 1000;
    const tiers = (gs: typeof r.variants) =>
      `${gs.filter((g) => g.blockers.length === 0 && g.addsQids === 0).length} mergeable, ${gs.filter((g) => g.blockers.length === 0 && g.addsQids > 0).length} need qids, ${gs.filter((g) => g.blockers.length > 0).length} blocked`;
    console.log(
      [
        `probe index: ${probeSeconds.toFixed(1)} s; planning and proving: ${seconds.toFixed(1)} s`,
        show("consolidate", files.length, consolidate),
        show("use-include", withInclude.length, use),
        show("extract-include", blocks.length, extract),
        show("merge-variants", variants.length, merge),
        show("merge-variants, every group", r.variants.length, mergeAll),
        `variant groups: ${r.variants.length} (${tiers(r.variants)}); top ${TOP}: ${tiers(variants)}`,
        ...[...new Map(r.variants.flatMap((g) => g.blockers.map((b) => gist(b))).map((b) => [b, 0])).keys()].map((b) => `  blocker: ${b}`),
        `time per kind (plan + proof, s): ${times.map((x) => x.toFixed(1)).join(", ")}`,
      ].join("\n"),
    );
    // Consolidation and extraction never change what is published (they are refused instead).
    expect([...consolidate.failed, ...extract.failed, ...use.failed]).toEqual([]);
    expect(consolidate.proven + use.proven + extract.proven + merge.proven).toBeGreaterThan(0);
  });
});
