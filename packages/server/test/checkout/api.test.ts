// Whole-checkout acceptance of the API over $WMS_CONF (read only; skipped without WMS_CONF).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { listProducts, openCheckout, validateProduct, type RootKind } from "@smartmet-layer-editor/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { confinedFs } from "../../src/confine.js";
import type { ProblemsDto, ProductDto, SearchDto, TreeDto } from "../../src/dto.js";
import { newToken } from "../../src/security.js";

const SKIP_MESSAGE = "WMS_CONF not set: whole-checkout tests skipped";
const ROOTS: RootKind[] = ["wms", "dali", "csection"];
/** The API serves the three roots; the top-level resources/ directory is not one (toAbs gives 400). */
const FILE_ROOTS = ROOTS as string[];
/** Product counts measured in phase 1; compared with listProducts if the checkout has moved on. */
const PHASE1_COUNTS: Record<string, number> = { wms: 1629, dali: 126, csection: 6 };

const conf = process.env.WMS_CONF;

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const st = e.isSymbolicLink() ? fs.statSync(p, { throwIfNoEntry: false }) : undefined;
      if (e.isDirectory() || st?.isDirectory()) walk(p);
      else if (e.isFile() || st?.isFile()) out.push(p);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out.sort();
}

function snapshot(real: string): { git: string; hashes: string } {
  const r = spawnSync("git", ["-C", real, "status", "--porcelain"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git status failed (${r.status}): ${r.stderr}`);
  const git = r.stdout;
  const h = createHash("sha256");
  for (const r of FILE_ROOTS) {
    for (const f of walkFiles(path.join(real, r))) {
      h.update(path.relative(real, f) + "\0");
      h.update(createHash("sha256").update(fs.readFileSync(f)).digest());
    }
  }
  return { git, hashes: h.digest("hex") };
}

if (!conf) {
  describe.skip(SKIP_MESSAGE, () => {
    it("api over the real checkout", () => {});
  });
} else {
  describe("API over the real checkout", () => {
    const token = newToken();
    const real = fs.realpathSync.native(conf);
    const co = openCheckout(confinedFs(real), real);
    let app: Awaited<ReturnType<typeof createApp>>["app"];
    let state: Awaited<ReturnType<typeof createApp>>["state"];
    let base = "";
    let before: ReturnType<typeof snapshot>;
    const logged: unknown[] = [];

    const get = async (p: string) => {
      const r = await fetch(`${base}${p}`, { headers: { authorization: `Bearer ${token}` } });
      return { status: r.status, text: await r.text() };
    };
    const q = encodeURIComponent;

    beforeAll(async () => {
      before = snapshot(real);
      let port = 0;
      ({ app, state } = await createApp({ conf: real, token, port: () => port, watch: false, log: (e) => logged.push(e) }));
      await app.listen({ host: "127.0.0.1", port: 0 });
      port = (app.server.address() as AddressInfo).port;
      base = `http://127.0.0.1:${port}`;
    });
    afterAll(async () => {
      await app?.close();
      // After the server is closed, so nothing can still be written; a failure here fails the suite.
      expect(logged, "server errors").toEqual([]);
      const after = snapshot(real);
      expect(after.git, "checkout untouched: git status --porcelain").toBe(before.git);
      expect(after.hashes, "checkout untouched: SHA-256 of every file under the roots").toBe(before.hashes);
    });

    const productFiles = () => ROOTS.flatMap((r) => listProducts(co, r).map((p) => path.relative(real, p.file)));

    it("tree counts", async () => {
      const r = await get("/api/tree");
      expect(r.status).toBe(200);
      const tree = JSON.parse(r.text) as TreeDto;
      for (const root of ROOTS) {
        const n = (tree.roots.find((x) => x.root === root)?.customers ?? []).reduce((s, c) => s + c.products.length, 0);
        expect(n).toBe(listProducts(co, root).length);
        expect(n).toBeGreaterThan(0);
        if (n !== PHASE1_COUNTS[root]) console.warn(`${root}: ${n} products (phase 1 measured ${PHASE1_COUNTS[root]}); checkout has changed`);
      }
    });

    it("every product answers", async () => {
      const files = productFiles();
      const times: [number, string][] = [];
      const t0 = performance.now();
      let spans = 0;
      let resolvedLayers = 0;
      for (const f of files) {
        const t = performance.now();
        const r = await get(`/api/product?file=${q(f)}`);
        times.push([performance.now() - t, f]);
        expect(r.status, f).toBe(200);
        const dto = JSON.parse(r.text) as ProductDto;
        expect(dto.layers.length, f).toBeGreaterThan(0);
        for (const l of dto.layers) {
          if (l.resolved !== undefined) resolvedLayers++;
          for (const s of l.resolved?.spans ?? []) {
            spans++;
            expect(s.source.file.startsWith("/") || s.source.file.split("/").includes(".."), `${f}: ${s.source.file}`).toBe(false);
          }
        }
      }
      expect(resolvedLayers, "layers with resolved text").toBeGreaterThan(0);
      expect(spans, "resolved spans checked").toBeGreaterThan(0);
      const total = performance.now() - t0;
      times.sort((a, b) => b[0] - a[0]);
      console.log(`products: ${files.length} requests in ${(total / 1000).toFixed(1)} s; slowest 5:\n` + times.slice(0, 5).map(([ms, f]) => `  ${ms.toFixed(0)} ms ${f}`).join("\n"));
      expect(times[0][0], times[0][1]).toBeLessThan(2000);
    });

    it("every file under the roots answers 200", async () => {
      const files = FILE_ROOTS.flatMap((r) => walkFiles(path.join(real, r))).map((f) => path.relative(real, f));
      const t0 = performance.now();
      const bad: string[] = [];
      for (const f of files) {
        const r = await get(`/api/file?file=${q(f)}`);
        if (r.status !== 200) bad.push(`${r.status} ${f}`);
      }
      console.log(`files: ${files.length} requests in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      expect(bad.slice(0, 20)).toEqual([]);
    });

    it("index ready, search works", async () => {
      for (let i = 0; i < 6000 && state.status().state !== "ready"; i++) await new Promise((r) => setTimeout(r, 50));
      expect(state.status().state).toBe("ready");
      const s = JSON.parse((await get("/api/search?q=temperature")).text) as SearchDto;
      expect(s.indexing).toBe(false);
      expect(s.hits.length).toBeGreaterThan(0);
      const p = JSON.parse((await get("/api/problems")).text) as ProblemsDto;
      expect(p.products.length).toBeGreaterThan(0);
      expect(p.products.every((x) => typeof x.errors === "number")).toBe(true);
      const apiErrors = p.products.reduce((n, x) => n + (x.errors ?? 0), 0);
      let expected = 0;
      for (const root of ROOTS) {
        for (const pr of listProducts(co, root)) expected += validateProduct(co, pr).filter((i) => i.severity === "error").length;
      }
      expect(expected).toBeGreaterThan(0);
      expect(apiErrors).toBe(expected);
    });
  });
}
