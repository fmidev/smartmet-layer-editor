// Phase 6 acceptance on a copy (opt-in via WMS_CONF; SMARTMETD_REAL=1 adds the server check). The checkout
// is copied and made a git repository. From the real duplication report one sample group of each
// refactoring kind is picked (a duplicate CSS group; an existing include used for a repeated block, else
// a use-include suggestion, else skipped with the reason logged; a repeated block extracted into a new
// include; a mergeable variant group of 3 or more products). Each is previewed (proof ok), applied, linted
// (no new problems against the lint of the same files before), and undone (the copy is byte-identical).
// Then the chosen ones are applied together, proved, and committed on feature/PAK-99999 through the git API.
// The real checkout is untouched.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import type { DuplicatesDto, EditResponse, GitCommitResponse, GitStatusDto, LintResultDto, RefactorApplyResponse, RefactorCheckEvent, RefactorPreviewDto, RefactorRequest, SuggestionsDto } from "../../src/dto.js";
import { newToken } from "../../src/security.js";
import { SmartmetManager } from "../../src/smartmetd.js";
import { copyCheckout, realStatus, treeHash } from "./helpers.js";

const conf = process.env.WMS_CONF;
const realServer = process.env.SMARTMETD_REAL === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed (${r.status}): ${r.stderr}`);
  return r.stdout.trim();
}

type Problem = LintResultDto["problems"][number];
const key = (p: Problem) => `${p.file}|${p.tool}|${p.rule ?? ""}|${p.message}`;
const counts = (ps: Problem[]) => {
  const m = new Map<string, number>();
  for (const p of ps) m.set(key(p), (m.get(key(p)) ?? 0) + 1);
  return m;
};

describe.runIf(conf !== undefined)("refactoring on a copy", () => {
  it(realServer ? "variant merge with a real server check" : "one of each kind, apply, lint, undo; all together and committed", async () => {
    const real = fs.realpathSync.native(conf!);
    const realBefore = realStatus(real);
    const realHash = treeHash(real);
    const { tmp, copy } = copyCheckout(real, "smartmet-layer-editor-refactor-");
    const t00 = Date.now();
    const lap = (s: string) => {
      const line = `[${((Date.now() - t00) / 1000).toFixed(1)} s] ${s}`;
      console.log(line);
      if (process.env.ACCEPT_LOG) fs.appendFileSync(process.env.ACCEPT_LOG, line + "\n");
    };
    let pid: number | undefined;
    try {
      if (fs.existsSync(path.join(real, "node_modules"))) fs.symlinkSync(path.join(real, "node_modules"), path.join(copy, "node_modules"), "dir");
      git(copy, ["init", "-q", "-b", "main"]);
      git(copy, ["config", "user.name", "Acceptance Test"]);
      git(copy, ["config", "user.email", "acceptance@example.invalid"]);
      git(copy, ["config", "commit.gpgsign", "false"]);
      fs.appendFileSync(path.join(copy, ".git/info/exclude"), "node_modules\n");
      git(copy, ["add", "-A"]);
      git(copy, ["commit", "-q", "-m", "initial"]);
      const bare = path.join(tmp, "origin.git");
      git(tmp, ["init", "-q", "--bare", "-b", "main", bare]);
      git(copy, ["remote", "add", "origin", bare]);
      git(copy, ["push", "-q", "origin", "main"]);
      git(copy, ["fetch", "-q", "origin"]);
      git(copy, ["remote", "set-head", "origin", "main"]);
      git(copy, ["config", "branch.main.remote", "origin"]);
      git(copy, ["config", "branch.main.merge", "refs/heads/main"]);
      const original = treeHash(copy);

      const token = newToken();
      const ac = new AbortController();
      let port = 0;
      const m = realServer ? new SmartmetManager({ mode: "managed", conf: copy }, { readyTimeoutMs: 180_000 }) : undefined;
      const { app, state } = await createApp({ conf: copy, token, port: () => port, watch: false, ...(m ? { smartmet: m } : {}) });
      try {
        await app.listen({ host: "127.0.0.1", port: 0 });
        port = (app.server.address() as AddressInfo).port;
        const base = `http://127.0.0.1:${port}`;
        const raw = async (p: string, init?: RequestInit) => {
          const res = await fetch(`${base}${p}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
          return { status: res.status, text: await res.text() };
        };
        const json = async <T>(p: string, init?: RequestInit): Promise<T> => {
          const r = await raw(p, init);
          expect(r.status, `${p}: ${r.text.slice(0, 500)}`).toBe(200);
          return JSON.parse(r.text) as T;
        };
        const post = <T>(p: string, body: unknown) => json<T>(p, { method: "POST", body: JSON.stringify(body) });
        // POST with retries while the probe index of the current state is made (503 analysis-updating)
        const postRetry = async (p: string, body: unknown) => {
          for (let i = 0; i < 40; i++) {
            const r = await raw(p, { method: "POST", body: JSON.stringify(body) });
            if (r.status !== 503) return r;
            await sleep(Math.min(500 * 2 ** Math.min(i, 3), 4000));
          }
          throw new Error(`${p}: still 503`);
        };
        for (let i = 0; i < 12000 && state.status().state !== "ready"; i++) await sleep(50);
        expect(state.status().state).toBe("ready");
        if (m) {
          await m.start();
          for (let i = 0; i < 600 && m.status().state !== "ready"; i++) await sleep(500);
          pid = m.status().pid;
          lap(`smartmetd ${m.status().state} pid ${pid}`);
        }

        // SSE events collected from now on
        const events: RefactorCheckEvent[] = [];
        void (async () => {
          try {
            const res = await fetch(`${base}/api/events`, { headers: { authorization: `Bearer ${token}` }, signal: ac.signal });
            const dec = new TextDecoder();
            let buf = "";
            for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
              buf += dec.decode(chunk, { stream: true });
              let i: number;
              while ((i = buf.indexOf("\n\n")) >= 0) {
                const block = buf.slice(0, i);
                buf = buf.slice(i + 2);
                const line = block.split("\n").find((l) => l.startsWith("data:"));
                if (line === undefined) continue;
                try {
                  const ev = JSON.parse(line.slice(5)) as { type: string };
                  if (ev.type === "refactor-check") events.push(ev as RefactorCheckEvent);
                } catch {
                  /* not JSON */
                }
              }
            }
          } catch {
            /* aborted */
          }
        })();

        // the report
        let dup: DuplicatesDto;
        const t0 = Date.now();
        for (;;) {
          dup = await json<DuplicatesDto>("/api/duplicates");
          if (!dup.indexing && !dup.unanalysed && !dup.updating) break;
          expect(Date.now() - t0, "report in time").toBeLessThan(300_000);
          await sleep(1000);
        }
        expect(dup.failed).toBeUndefined();
        lap(`report: ${dup.files.length} file groups, ${dup.blocks.length} blocks (${dup.blocks.filter((b) => b.existingInclude).length} with an include), ${dup.variants.length} variant groups`);

        const lint = (files: string[]) => (files.length === 0 ? Promise.resolve({ tools: [], problems: [] } as LintResultDto) : post<LintResultDto>("/api/lint", { files }));
        const preview = async (req: RefactorRequest) => {
          const r = await postRetry("/api/refactor/preview", req);
          if (r.status !== 200) console.log(`  preview ${r.status}: ${r.text.slice(0, 200)}`);
          return r.status === 200 ? (JSON.parse(r.text) as RefactorPreviewDto) : undefined;
        };
        const touched = new Set<string>();
        type Chosen = { label: string; req: RefactorRequest; files: string[] };
        const chosen: Chosen[] = [];

        /** previews candidates until one with an ok proof and files disjoint from the chosen ones is found */
        const pick = async (label: string, cands: RefactorRequest[]) => {
          for (const req of cands.slice(0, 15)) {
            const pv = await preview(req);
            if (pv === undefined || !pv.proof.ok) {
              lap(`  ${label}: candidate rejected: ${pv === undefined ? "refused/failed" : JSON.stringify(pv.proof.differences).slice(0, 200)}`);
              continue;
            }
            const files = pv.diff.map((d) => d.file);
            if (files.some((f) => touched.has(f))) {
              lap(`  ${label}: candidate overlaps the chosen ones`);
              continue;
            }
            return { req, pv, files };
          }
          return undefined;
        };

        const kinds: { label: string; cands: RefactorRequest[]; skip?: string }[] = [];
        // consolidate: CSS groups first
        kinds.push({
          label: "consolidate (CSS)",
          cands: dup.files.filter((g) => g.files.every((f) => f.endsWith(".css"))).map((g) => g.refactor),
        });
        // use-include: a repeated block with an existing include, else a suggestion
        const useCands: RefactorRequest[] = [];
        for (const b of dup.blocks) {
          if (b.existingInclude === undefined) continue;
          for (const o of b.occurrences) useCands.push({ kind: "use-include", args: { product: o.file, path: o.path, include: b.existingInclude } });
        }
        let useSkip: string | undefined;
        if (useCands.length === 0) {
          const products = [...new Set(dup.blocks.flatMap((b) => b.occurrences.map((o) => o.file)))].filter((f) => /^(wms|dali)\//.test(f)).slice(0, 60);
          for (const p of products) {
            const s = await json<SuggestionsDto>(`/api/suggestions?product=${encodeURIComponent(p)}`);
            for (const sg of s.suggestions) if (sg.kind === "use-include") useCands.push(sg.refactor);
            if (useCands.length >= 5) break;
          }
          if (useCands.length === 0) useSkip = "no repeated block has an existing include and no product has a use-include suggestion in this checkout";
        }
        kinds.push({ label: "use-include", cands: useCands, ...(useSkip ? { skip: useSkip } : {}) });
        // extract-include: repeated blocks without an include, into a new file in a legends/templates directory
        const exCands: RefactorRequest[] = [];
        for (const b of dup.blocks) {
          if (b.existingInclude !== undefined || b.occurrences.length < 2) continue;
          const files = new Set(b.occurrences.map((o) => o.file));
          if (files.size < 2 || ![...files].every((f) => /^(wms|dali)\//.test(f))) continue;
          // a new include must be below a customer's layers/
          const cust = /^(wms\/customers\/[^/]+)\//.exec(b.occurrences[0].file)?.[1];
          if (cust === undefined || !fs.existsSync(path.join(copy, cust, "layers"))) continue;
          exCands.push({ kind: "extract-include", args: { occurrences: b.occurrences, newFile: `${cust}/layers/slayer-acceptance-${b.hash.slice(0, 8)}.json` } });
        }
        kinds.push({ label: "extract-include", cands: exCands });
        kinds.push({
          label: "merge-variants",
          cands: dup.variants.filter((v) => v.blockers.length === 0 && v.addsQids === 0 && v.products.length >= 3 && v.refactor !== undefined).map((v) => v.refactor!),
        });

        const order = realServer ? kinds.filter((k) => k.label === "merge-variants") : kinds;
        for (const k of order) {
          if (k.skip !== undefined || k.cands.length === 0) {
            lap(`SKIP ${k.label}: ${k.skip ?? "no candidates in the report"}`);
            expect(k.label, "only use-include may be skipped").toBe("use-include");
            continue;
          }
          const t1 = Date.now();
          const picked = await pick(k.label, k.cands);
          expect(picked, `a ${k.label} candidate whose proof is ok`).toBeDefined();
          const { req, pv, files } = picked!;
          lap(`${k.label}: ${JSON.stringify(req.args).slice(0, 300)}; diff ${files.length} files; proof checked ${pv.proof.checked}`);
          expect(pv.proof.ok).toBe(true);
          expect(pv.proof.differences).toEqual([]);
          const existing = pv.diff.filter((d) => d.old !== undefined && d.new !== undefined).map((d) => d.file);
          const created = pv.diff.filter((d) => d.old === undefined).map((d) => d.file);
          const before = await lint(existing);
          const ap = await postRetry("/api/refactor/apply", { planId: pv.planId });
          expect(ap.status, ap.text.slice(0, 500)).toBe(200);
          const applied = JSON.parse(ap.text) as RefactorApplyResponse;
          const after = await lint([...existing, ...created]);
          const was = counts(before.problems);
          const bad = [...counts(after.problems)].filter(([kk, n]) => n > (was.get(kk) ?? 0));
          expect(bad, `new lint problems after ${k.label}`).toEqual([]);
          expect(after.problems.filter((p) => created.includes(p.file) && p.severity === "error")).toEqual([]);
          lap(`${k.label}: applied, serverCheck ${applied.serverCheck.status}; lint before ${before.problems.length}, after ${after.problems.length} problems; tools ${JSON.stringify(after.tools.map((t) => `${t.name}:${t.ran ? "ran" : t.reason ?? "no"}`))}`);
          if (realServer) {
            const t2 = Date.now();
            for (; events.length === 0 && Date.now() - t2 < 150_000; ) await sleep(1000);
            expect(events.length, "a refactor-check event").toBeGreaterThan(0);
            const ev = events[0];
            lap(`refactor-check: ok ${ev.ok}, checked ${ev.checked}/${ev.total}, waited ${ev.waited}, differences ${JSON.stringify(ev.differences)}, note ${ev.note ?? ""}, error ${ev.error ?? ""}`);
            expect(ev.ok, JSON.stringify(ev)).toBe(true);
            expect(ev.differences).toEqual([]);
            expect(["changed", "settled"]).toContain(ev.waited);
          }
          const u = await post<EditResponse>("/api/undo", { id: applied.undoId });
          expect(u).toBeDefined();
          if (realServer) await sleep(1000);
          expect(treeHash(copy), `${k.label}: undo restores the copy`).toBe(original);
          lap(`${k.label}: undone, copy identical (${((Date.now() - t1) / 1000).toFixed(1)} s)`);
          chosen.push({ label: k.label, req, files });
          for (const f of files) touched.add(f);
        }
        if (realServer) return;

        // all together, sequentially, then commit on a feature branch
        const started = await post<GitStatusDto>("/api/git/start", { ticket: "PAK-99999" });
        expect(started.branch).toBe("feature/PAK-99999");
        for (const c of chosen) {
          const pv = await preview(c.req);
          expect(pv, `${c.label} previews after the others`).toBeDefined();
          expect(pv!.proof.ok, `${c.label} proof`).toBe(true);
          const ap = await postRetry("/api/refactor/apply", { planId: pv!.planId });
          expect(ap.status, `${c.label}: ${ap.text.slice(0, 500)}`).toBe(200);
        }
        const st = await json<GitStatusDto>("/api/git/status");
        const changed = st.changed.map((c) => c.file);
        expect(changed.length).toBeGreaterThan(0);
        lap(`together: ${changed.length} changed files (${chosen.map((c) => c.label).join(", ")})`);
        const msg = "[PAK-99999] refactorings";
        let r = await raw("/api/git/commit", { method: "POST", body: JSON.stringify({ files: changed, message: msg }) });
        if (r.status === 422) {
          const l = (JSON.parse(r.text) as { lint: LintResultDto }).lint;
          const errs = l.problems.filter((p) => p.severity === "error");
          const missing = l.tools.filter((t) => !t.ran && t.reason !== undefined);
          console.log(`commit blocked by lint: ${errs.length} errors, unavailable tools ${JSON.stringify(missing)}`);
          expect(errs, "no lint errors").toEqual([]);
          expect(missing.length, "only unavailable tools block").toBeGreaterThan(0);
          r = await raw("/api/git/commit", { method: "POST", body: JSON.stringify({ files: changed, message: msg, overrideLint: true }) });
        }
        expect(r.status, r.text.slice(0, 500)).toBe(200);
        const c = JSON.parse(r.text) as GitCommitResponse;
        expect(git(copy, ["rev-parse", "HEAD"]).startsWith(c.commit)).toBe(true);
        expect(git(copy, ["symbolic-ref", "--short", "HEAD"])).toBe("feature/PAK-99999");
        expect(git(copy, ["status", "--porcelain"])).toBe("");
        lap(`committed ${c.commit}`);
      } finally {
        ac.abort();
        for (let i = 0; i < 12000 && state.status().state === "building"; i++) await sleep(50);
        await app.close();
      }
    } finally {
      if (pid !== undefined) {
        await sleep(1500);
        try {
          process.kill(pid, 0);
          console.log(`smartmetd ${pid} still alive after close`);
        } catch {
          /* gone */
        }
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    expect(realStatus(real)).toBe(realBefore);
    expect(treeHash(real)).toBe(realHash);
  }, 1_200_000);
});
