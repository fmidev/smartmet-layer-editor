// Whole-checkout preview (opt-in: WMS_CONF and SMARTMETD_REAL=1). The checkout is copied without .git
// and node_modules into a temp directory, the managed smartmetd serves the copy, and the preview
// routes are exercised: GetCapabilities size and time against the proxy's 20 MB cap, options, a map
// and the cnf comparison of a product the 2008 test data can render, and a Dali product.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import type { PreviewCnfDto, PreviewOptionsDto } from "../../src/dto.js";
import { newToken } from "../../src/security.js";
import { SmartmetManager } from "../../src/smartmetd.js";

const conf = process.env.WMS_CONF;
const MAX_BYTES = 20 * 1024 * 1024;

describe.runIf(conf !== undefined && process.env.SMARTMETD_REAL === "1")("preview on a copy of the whole checkout", () => {
  it("capabilities, options, map and cnf", async () => {
    const real = fs.realpathSync.native(conf!);
    const status = () => spawnSync("git", ["-C", real, "status", "--porcelain", "--ignored"], { encoding: "utf8" }).stdout;
    const before = status();
    const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-preview-")));
    const copy = path.join(tmp, "conf");
    const r = spawnSync("rsync", ["-a", "--exclude", ".git", "--exclude", "node_modules", `${real}/`, `${copy}/`]);
    expect(r.status).toBe(0);
    const token = newToken();
    const m = new SmartmetManager({ mode: "managed", conf: copy }, { readyTimeoutMs: 180_000 });
    let port = 0;
    const { app } = await createApp({ conf: copy, token, port: () => port, watch: false, smartmet: m });
    try {
      await app.listen({ host: "127.0.0.1", port: 0 });
      port = (app.server.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;
      const get = async (p: string) => {
        const res = await fetch(`${base}${p}`, { headers: { authorization: `Bearer ${token}` } });
        const bytes = Buffer.from(await res.arrayBuffer());
        let body: any;
        try {
          body = JSON.parse(bytes.toString("utf8"));
        } catch {
          body = undefined;
        }
        return { status: res.status, type: res.headers.get("content-type"), bytes, body };
      };
      const q = (o: Record<string, string>) => new URLSearchParams(o).toString();

      const t0 = Date.now();
      await m.start();
      expect(m.status().state).toBe("ready");
      console.log(`smartmetd ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

      for (let i = 0; i < 2; i++) {
        const t1 = Date.now();
        const caps = await fetch(`${m.status().url}/wms?service=WMS&request=GetCapabilities&version=1.3.0`);
        const text = await caps.text();
        console.log(`GetCapabilities: HTTP ${caps.status}, ${Buffer.byteLength(text)} bytes, ${Date.now() - t1} ms, ${(text.match(/<Layer[\s>]/g) ?? []).length} <Layer>`);
        expect(Buffer.byteLength(text)).toBeLessThan(MAX_BYTES / 4);
      }

      const wms = "wms/customers/fmi/products/ecmwf/europe/precipitation.json";
      const t2 = Date.now();
      const opts = await get(`/api/preview/options?${q({ product: wms })}`);
      console.log(`options: ${Date.now() - t2} ms`, JSON.stringify({ ...opts.body, times: `${opts.body?.times?.length} times` }));
      expect((opts.body as PreviewOptionsDto).listed).toBe(true);
      const map = await get(`/api/preview/map?${q({ product: wms, time: "2008-08-05T12:00:00Z", width: "600", height: "1000" })}`);
      console.log("map:", map.status, map.type, map.bytes.length, map.status !== 200 ? map.body : "");
      expect(map.status).toBe(200);
      const gray = await get(`/api/preview/map?${q({ product: wms, style: "gray", time: "2008-08-05T12:00:00Z" })}`);
      console.log("map gray:", gray.status, gray.type, gray.bytes.length);
      const legend = await get(`/api/preview/legend?${q({ product: wms })}`);
      console.log("legend:", legend.status, legend.type, legend.status !== 200 ? legend.body : legend.bytes.length);
      for (const stage of ["1", "2", "3", "4"]) {
        const cnf = (await get(`/api/preview/cnf?${q({ product: wms, stage })}`)).body as PreviewCnfDto;
        console.log(`cnf stage ${stage}: equal ${cnf.equal}`, JSON.stringify(cnf.differences.slice(0, 3)), cnf.notes ?? "");
        expect(cnf.equal).toBe(true);
      }

      const dali = await get(`/api/preview/map?${q({ product: "dali/customers/monitor/products/monitor-test.json", time: "2008-08-05T12:00:00Z" })}`);
      console.log("dali monitor-test:", dali.status, dali.type, dali.bytes.length);
      expect(dali.status).toBe(200);
      const failing = await get(`/api/preview/map?${q({ product: "dali/customers/pv/products/raw.json", time: "2008-08-05T12:00:00Z" })}`);
      console.log("dali pv/raw:", failing.status, failing.body);
      expect(JSON.stringify(failing.body ?? "")).not.toContain(copy);
    } finally {
      await app.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    expect(status()).toBe(before);
  }, 600_000);
});
