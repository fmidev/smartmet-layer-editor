// Phase 5 acceptance on a copy (opt-in via WMS_CONF): git and linters through the HTTP API. The checkout
// is copied, made a git repository with an initial commit, a temp bare repository as origin (main,
// origin/HEAD). start (feature/PAK-12345) → a CSS colour edit → lint of the changed files → commit →
// push; the bare repository then has the branch at the commit. After start, origin's fetch URL is a faked https GitHub
// URL (the push URL is the bare repository), so prUrl is derived from it. The real checkout is untouched.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import type { EditResponse, GitCommitResponse, GitPushResponse, GitStatusDto, LintResultDto, OutlineDto, ProductDto, ScaleDto, ScaleOpRequest } from "../../src/dto.js";
import { newToken } from "../../src/security.js";
import { copyCheckout, realStatus, treeHash } from "./helpers.js";

const conf = process.env.WMS_CONF;
const FETCH_URL = "https://github.com/fmidev/smartmet-plugin-wms-conf.git";

function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed (${r.status}): ${r.stderr}`);
  return r.stdout.trim();
}

describe.runIf(conf !== undefined)("git and linters on a copy", () => {
  it("start, edit, lint, commit, push", async () => {
    const real = fs.realpathSync.native(conf!);
    const realBefore = realStatus(real);
    const realHash = treeHash(real);
    const { tmp, copy } = copyCheckout(real, "smartmet-layer-editor-git-");
    const bare = path.join(tmp, "origin.git");
    try {
      if (fs.existsSync(path.join(real, "node_modules"))) fs.symlinkSync(path.join(real, "node_modules"), path.join(copy, "node_modules"), "dir");
      git(copy, ["init", "-q", "-b", "main"]);
      git(copy, ["config", "user.name", "Acceptance Test"]);
      git(copy, ["config", "user.email", "acceptance@example.invalid"]);
      git(copy, ["config", "commit.gpgsign", "false"]);
      fs.appendFileSync(path.join(copy, ".git/info/exclude"), "node_modules\n");
      git(copy, ["add", "-A"]);
      git(copy, ["commit", "-q", "-m", "initial"]);
      const initial = git(copy, ["rev-parse", "HEAD"]);
      git(tmp, ["init", "-q", "--bare", "-b", "main", bare]);
      git(copy, ["remote", "add", "origin", bare]);
      git(copy, ["push", "-q", "origin", "main"]);
      git(copy, ["fetch", "-q", "origin"]);
      git(copy, ["remote", "set-head", "origin", "main"]);
      git(copy, ["config", "branch.main.remote", "origin"]);
      git(copy, ["config", "branch.main.merge", "refs/heads/main"]);

      const token = newToken();
      let port = 0;
      const { app, state } = await createApp({ conf: copy, token, port: () => port, watch: false });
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
        for (let i = 0; i < 12000 && state.status().state !== "ready"; i++) await new Promise((r) => setTimeout(r, 50));
        expect(state.status().state).toBe("ready");

        const st0 = await json<GitStatusDto>("/api/git/status");
        expect(st0).toMatchObject({ isRepo: true, branch: "main", onDefault: true, defaultBranch: "main" });
        expect(st0.changed).toEqual([]);

        const started = await post<GitStatusDto>("/api/git/start", { ticket: "PAK-12345" });
        expect(started.branch).toBe("feature/PAK-12345");
        expect(started.ticket).toBe("PAK-12345");
        expect(git(copy, ["symbolic-ref", "--short", "HEAD"])).toBe("feature/PAK-12345");
        // start is the only fetch; from here origin's fetch URL is a faked https GitHub URL (webUrl, prUrl;
        // never contacted) and the push goes to the bare repository
        git(copy, ["remote", "set-url", "origin", FETCH_URL]);
        git(copy, ["remote", "set-url", "--push", "origin", bare]);
        expect((await json<GitStatusDto>("/api/git/status")).remote?.webUrl).toBe(FETCH_URL.replace(/\.git$/, ""));

        // a CSS colour edit through the scale API
        const rel = "wms/customers/fmi/products/ecmwf/europe/precipitation.json";
        const dto = await json<ProductDto>(`/api/product?file=${encodeURIComponent(rel)}`);
        let node: OutlineDto | undefined;
        const walk = (ns: OutlineDto[]) => {
          for (const n of ns) {
            if (n.layerType === "isoband" && node === undefined) node = n;
            walk(n.children);
          }
        };
        walk(dto.layers[0].outline);
        expect(node, "an isoband layer").toBeDefined();
        const target = { product: rel, layer: node!.path, ...(dto.hasVariants ? { variant: 0 } : {}) };
        const s = await json<ScaleDto>(`/api/scale?product=${encodeURIComponent(rel)}&layer=${encodeURIComponent(JSON.stringify(target.layer))}${dto.hasVariants ? "&variant=0" : ""}`);
        const css = s.cssFile!;
        expect(css, "a CSS file").toBeDefined();
        const i = s.bands.findIndex((b) => b.colourSource === "css" && b.fill?.hex !== undefined && !b.point);
        expect(i).toBeGreaterThanOrEqual(0);
        const alpha = s.bands[i].fill?.alpha ?? 1;
        const colour = alpha < 1 ? `rgba(18,52,86,${alpha})` : "#123456";
        const req: ScaleOpRequest = { target, op: "colour", args: { index: i, colour, which: "fill" }, baseHashes: s.hashes, label: "Set colour" };
        await post<EditResponse>("/api/scale/op", req);

        const st1 = await json<GitStatusDto>("/api/git/status");
        expect(st1.changed.map((c) => c.file)).toEqual([css]);

        // the linters on the changed file: stylelint ran, no errors (other tools may be unavailable)
        const lint = await json<LintResultDto>("/api/lint/changed");
        const tools = Object.fromEntries(lint.tools.map((t) => [t.name, t]));
        console.log("lint tools:", JSON.stringify(lint.tools));
        expect(tools.stylelint.ran, JSON.stringify(tools.stylelint)).toBe(true);
        expect(lint.problems.filter((p) => p.severity === "error"), JSON.stringify(lint.problems)).toEqual([]);

        const c = await post<GitCommitResponse>("/api/git/commit", { files: [css], message: "[PAK-12345] test" });
        expect(c.commit).toMatch(/^[0-9a-f]{7,40}$/);
        const head = git(copy, ["rev-parse", "HEAD"]);
        expect(head.startsWith(c.commit)).toBe(true);
        expect(git(copy, ["log", "--format=%H %s"]), "log").toBe(`${head} [PAK-12345] test\n${initial} initial`);
        expect(git(copy, ["log", "-1", "--format=%s"])).toBe("[PAK-12345] test");
        expect(git(copy, ["show", "--name-only", "--format=", "HEAD"])).toBe(css);

        const pushed = await post<GitPushResponse>("/api/git/push", {});
        expect(pushed.pushed).toBe(true);
        expect(pushed.prUrl).toBe(`${FETCH_URL.replace(/\.git$/, "")}/compare/main...feature/PAK-12345?expand=1`);
        expect(git(bare, ["rev-parse", "refs/heads/feature/PAK-12345"])).toBe(head);
        expect(git(bare, ["rev-parse", "refs/heads/main"])).toBe(initial);
      } finally {
        for (let i = 0; i < 12000 && state.status().state === "building"; i++) await new Promise((r) => setTimeout(r, 50));
        await app.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    expect(realStatus(real)).toBe(realBefore);
    expect(treeHash(real)).toBe(realHash);
  }, 600_000);
});
