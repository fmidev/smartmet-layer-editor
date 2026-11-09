// End-to-end acceptance with a real SmartMet Server (opt-in: WMS_CONF and SMARTMETD_REAL=1). On a temp
// copy of the checkout the app runs with a managed smartmetd; an edit made through the API reaches the
// rendered map, undo restores the copy byte for byte, a killed smartmetd is restarted, closing the app
// leaves no smartmetd behind, and the real checkout is untouched.
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import type { EditResponse, OutlineDto, ProductDto, ScaleDto, ScaleOpRequest, SmartmetStatusDto } from "../../src/dto.js";
import { newToken } from "../../src/security.js";
import { SmartmetManager } from "../../src/smartmetd.js";
import { copyCheckout, realStatus, treeHash } from "./helpers.js";

const conf = process.env.WMS_CONF;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.runIf(conf !== undefined && process.env.SMARTMETD_REAL === "1")("editing reaches the preview of a real smartmetd", () => {
  it("edit, undo, restart, shutdown", async () => {
    const real = fs.realpathSync.native(conf!);
    const realBefore = realStatus(real);
    const { tmp, copy } = copyCheckout(real, "smartmet-layer-editor-accept-");
    const originalHash = treeHash(copy);
    const token = newToken();
    const m = new SmartmetManager({ mode: "managed", conf: copy }, { readyTimeoutMs: 180_000 });
    let port = 0;
    const { app, state } = await createApp({ conf: copy, token, port: () => port, watch: false, smartmet: m });
    let pid: number | undefined;
    try {
      await app.listen({ host: "127.0.0.1", port: 0 });
      port = (app.server.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;
      const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
      const raw = async (p: string, init?: RequestInit) => {
        const res = await fetch(`${base}${p}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
        const bytes = Buffer.from(await res.arrayBuffer());
        return { status: res.status, type: res.headers.get("content-type") ?? "", bytes, text: bytes.toString("utf8") };
      };
      const json = async <T>(p: string, init?: RequestInit): Promise<T> => {
        const r = await raw(p, init);
        expect(r.status, `${p}: ${r.text.slice(0, 300)}`).toBe(200);
        return JSON.parse(r.text) as T;
      };
      const post = (p: string, body: unknown) => raw(p, { method: "POST", body: JSON.stringify(body) });
      const smartmet = () => json<SmartmetStatusDto>("/api/smartmet");
      const until = async (what: string, ms: number, f: () => Promise<boolean>) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          if (await f()) return;
          await sleep(500);
        }
        throw new Error(`timeout waiting for ${what}`);
      };

      await m.start();
      await until("index", 120_000, async () => state.status().state === "ready");
      expect((await smartmet()).state).toBe("ready");
      pid = (await smartmet()).pid;
      expect(pid).toBeGreaterThan(0);

      const rel = "wms/customers/fmi/products/ecmwf/europe/precipitation.json";
      const map = () => raw(`/api/preview/map?${q({ product: rel, time: "2008-08-05T12:00:00Z", width: "600", height: "1000" })}`);
      const first = await map();
      expect(first.status).toBe(200);
      expect(first.type).toContain("image/png");
      expect(first.bytes.subarray(1, 4).toString()).toBe("PNG");

      // the CSS colours of the product's isoband layer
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
      const scaleOf = () => json<ScaleDto>(`/api/scale?product=${encodeURIComponent(rel)}&layer=${encodeURIComponent(JSON.stringify(target.layer))}${dto.hasVariants ? "&variant=0" : ""}`);
      const s0 = await scaleOf();
      expect(s0.cssFile, "a CSS file").toBeDefined();
      console.log(`isoband css file: ${s0.cssFile}, ${s0.bands.length} bands`);
      const colourBands = s0.bands.map((b, i) => ({ b, i })).filter(({ b }) => b.colourSource === "css" && b.fill?.hex !== undefined && !b.point).slice(0, 40);
      expect(colourBands.length).toBeGreaterThan(0);

      // every band gets another colour, so the change shows wherever the data is
      const undoIds: string[] = [];
      for (const { i } of colourBands) {
        const s = await scaleOf();
        const alpha = s.bands[i].fill?.alpha ?? 1;
        const colour = alpha < 1 ? `rgba(18,52,86,${alpha})` : "#123456";
        const req: ScaleOpRequest = { target, op: "colour", args: { index: i, colour, which: "fill" }, baseHashes: s.hashes, label: "Set colour" };
        const res = await post("/api/scale/op", req);
        expect(res.status, res.text).toBe(200);
        undoIds.push((JSON.parse(res.text) as EditResponse).undoId);
      }
      expect(treeHash(copy)).not.toBe(originalHash);
      const t0 = Date.now();
      let changed: Buffer | undefined;
      await until("the map to change (CSS re-check about every 10 s)", 20_000, async () => {
        const r = await map();
        if (r.status === 200 && !r.bytes.equals(first.bytes)) {
          changed = r.bytes;
          return true;
        }
        return false;
      });
      console.log(`map changed after ${((Date.now() - t0) / 1000).toFixed(1)} s (${changed!.length} bytes)`);

      for (const id of undoIds.reverse()) {
        const r = await post("/api/undo", { id });
        expect(r.status, r.text).toBe(200);
      }
      expect(treeHash(copy)).toBe(originalHash);
      await until("the map to be the original again", 20_000, async () => (await map()).bytes.equals(first.bytes));

      // Dali through the editor's preview proxy
      const dali = await raw(`/api/preview/map?${q({ product: "dali/customers/monitor/products/monitor-test.json", time: "2008-08-05T12:00:00Z" })}`);
      console.log("dali monitor-test:", dali.status, dali.type, dali.bytes.length);
      expect(dali.status).toBe(200);
      expect(dali.type).toMatch(/^image\//);
      const bad = await raw(`/api/preview/map?${q({ product: "dali/customers/pv/products/raw.json", time: "2008-08-05T12:00:00Z" })}`);
      expect(bad.status).toBe(502);
      expect(bad.text.length).toBeGreaterThan(0);
      expect(bad.text).not.toContain(copy);

      // kill the child: exited, then restart
      process.kill(pid!, "SIGKILL");
      await until("state exited", 30_000, async () => (await smartmet()).state === "exited");
      expect((await post("/api/smartmet/restart", {})).status).toBeLessThan(300);
      await until("ready again", 180_000, async () => (await smartmet()).state === "ready");
      const second = (await smartmet()).pid;
      expect(second).not.toBe(pid);
      pid = second;
      expect((await map()).status).toBe(200);
    } finally {
      await app.close();
      if (pid !== undefined) {
        for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
        expect(alive(pid), `smartmetd ${pid} gone after close`).toBe(false);
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    expect(realStatus(real)).toBe(realBefore);
  }, 900_000);
});
