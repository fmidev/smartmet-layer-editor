import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isProbeFilename, listProducts, openCheckout } from "@smartmet-layer-editor/core";
import { confinedFs } from "../src/confine.js";
import { checkRoots, probeDir, removeStaleProbes } from "../src/rootcheck.js";
import { ROOTS_NOT_VERIFIED, SmartmetManager } from "../src/smartmetd.js";
import { defaultServer, regionConfig, userConfigFile } from "../src/userconfig.js";
import { writeFixture } from "./fixture.js";

/**
 * A fake WMS that reads `root` like the plugin does for GetCapabilities: every *.json below
 * customers/<c>/products is a layer <c>:<name>; hidden ones only with show_hidden=1.
 */
function fakeWms(root: () => string): Promise<{ url: string; requests: string[]; close(): Promise<void> }> {
  const requests: string[] = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    requests.push(u.search);
    if (u.pathname !== "/wms") return void res.writeHead(404).end();
    const showHidden = u.searchParams.get("show_hidden") === "1";
    const names: string[] = [];
    const customers = path.join(root(), "customers");
    for (const c of fs.existsSync(customers) ? fs.readdirSync(customers) : []) {
      const dir = path.join(customers, c, "products");
      for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        if (f.startsWith(".") || !f.endsWith(".json")) continue;
        let hidden = false;
        try {
          hidden = (JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { hidden?: boolean }).hidden === true;
        } catch {
          continue;
        }
        if (!hidden || showHidden) names.push(`${c}:${f.slice(0, -5)}`);
      }
    }
    res.writeHead(200, { "content-type": "text/xml" }).end(`<WMS_Capabilities>${names.map((n) => `<Layer><Name>${n}</Name></Layer>`).join("")}</WMS_Capabilities>`);
  });
  return new Promise((resolve) =>
    srv.listen(0, "127.0.0.1", () =>
      resolve({
        url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`,
        requests,
        close: () => new Promise((r) => (srv.closeAllConnections(), srv.close(() => r()))),
      }),
    ),
  );
}

/** The fixture with the legend templates the server requires (they are not in the shared fixture). */
function fixture(): ReturnType<typeof writeFixture> {
  const fx = writeFixture();
  for (const t of ["symbol", "isoband", "isoline"]) fx.write(`wms/legends/templates/${t}.json`, "{}\n");
  return fx;
}

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const probes = (conf: string) => fs.readdirSync(path.join(conf, "wms/customers/fmi/products")).filter(isProbeFilename);

describe("root check", () => {
  it("verified when the server reads the checkout; the probe is removed", async () => {
    const fx = fixture();
    cleanups.push(fx.cleanup);
    const wms = await fakeWms(() => path.join(fx.conf, "wms"));
    cleanups.push(wms.close);
    const r = await checkRoots(wms.url, fx.conf, new AbortController().signal, { pollMs: 20, timeoutMs: 2000 });
    expect(r).toEqual({ result: "verified" });
    expect(probes(fx.conf)).toEqual([]);
    expect(wms.requests[0]).toContain("show_hidden=1");
  });

  it("mismatch when the server reads another directory", async () => {
    const fx = fixture();
    const other = fixture();
    cleanups.push(fx.cleanup, other.cleanup);
    const wms = await fakeWms(() => path.join(other.conf, "wms"));
    cleanups.push(wms.close);
    const r = await checkRoots(wms.url, fx.conf, new AbortController().signal, { pollMs: 20, timeoutMs: 200 });
    expect(r.result).toBe("mismatch");
    expect(r.result !== "verified" && r.reason).toMatch(/another directory/);
    expect(probes(fx.conf)).toEqual([]);
  });

  it("unknown when GetCapabilities never answers 200", async () => {
    const fx = fixture();
    cleanups.push(fx.cleanup);
    const srv = http.createServer((_q, s) => s.writeHead(500).end());
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => srv.close(r)));
    const r = await checkRoots(`http://127.0.0.1:${(srv.address() as { port: number }).port}`, fx.conf, new AbortController().signal, { pollMs: 20, timeoutMs: 100 });
    expect(r.result).toBe("unknown");
    expect(probes(fx.conf)).toEqual([]);
  });

  it("a customer without legend templates is not used", () => {
    const fx = writeFixture();
    cleanups.push(fx.cleanup);
    expect(probeDir(fx.conf)).toBeUndefined();
    fx.write("wms/customers/fmi/legends/templates/Symbol.json", "{}\n");
    fx.write("wms/legends/templates/isoband.json", "{}\n");
    fx.write("wms/legends/templates/isoline.json", "{}\n");
    expect(probeDir(fx.conf)?.customer).toBe("fmi");
  });

  it("unknown without a WMS products directory; nothing written", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slayer-rootcheck-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, "dali/customers/fmi/products"), { recursive: true });
    expect(probeDir(dir)).toBeUndefined();
    const r = await checkRoots("http://127.0.0.1:1", dir, new AbortController().signal, { pollMs: 20, timeoutMs: 100 });
    expect(r.result).toBe("unknown");
  });

  it("stopping removes the probe", async () => {
    const fx = fixture();
    cleanups.push(fx.cleanup);
    const wms = await fakeWms(() => "/nonexistent");
    cleanups.push(wms.close);
    const ac = new AbortController();
    const p = checkRoots(wms.url, fx.conf, ac.signal, { pollMs: 20, timeoutMs: 10_000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(probes(fx.conf)).toHaveLength(1);
    ac.abort();
    expect((await p).result).toBe("unknown");
    expect(probes(fx.conf)).toEqual([]);
  });

  it("stale probes are removed; probes are not products", () => {
    const fx = fixture();
    cleanups.push(fx.cleanup);
    fx.write("wms/customers/fmi/products/slayer-probe-0123456789abcdef.json", "{}\n");
    const co = openCheckout(confinedFs(fx.conf), fx.conf);
    expect(listProducts(co, "wms").map((p) => p.name)).not.toContain("slayer-probe-0123456789abcdef");
    removeStaleProbes(fx.conf);
    expect(probes(fx.conf)).toEqual([]);
    expect(isProbeFilename("slayer-probe-0123456789abcdef.json")).toBe(true);
    expect(isProbeFilename("slayer-probe-x.json")).toBe(false);
  });

  it("the manager reports the result for an external server with conf", async () => {
    const fx = fixture();
    cleanups.push(fx.cleanup);
    const wms = await fakeWms(() => path.join(fx.conf, "wms"));
    cleanups.push(wms.close);
    const m = new SmartmetManager({ mode: "external", url: wms.url, conf: fx.conf }, { healthMs: 10_000, rootCheck: { pollMs: 20, timeoutMs: 2000 } });
    cleanups.push(() => m.stop());
    const seen: (string | undefined)[] = [];
    m.onChange((s) => seen.push(s.rootCheck));
    await m.start();
    for (let i = 0; i < 100 && m.status().rootCheck !== "verified"; i++) await new Promise((r) => setTimeout(r, 20));
    expect(m.status()).toMatchObject({ mode: "external", state: "ready", rootCheck: "verified" });
    expect(m.status().reason).toBeUndefined();
    expect(seen).toContain("checking");
    // Without conf nothing is checked or written.
    const m2 = new SmartmetManager({ mode: "external", url: wms.url });
    cleanups.push(() => m2.stop());
    await m2.start();
    expect(m2.status()).toMatchObject({ state: "ready", reason: ROOTS_NOT_VERIFIED });
    expect(m2.status().rootCheck).toBeUndefined();
  });
});

describe("user configuration", () => {
  const tmp = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slayer-userconfig-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  };

  it("SLAYER_SMARTMET wins over the file", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "smartmet-layer-editor"));
    fs.writeFileSync(path.join(dir, "smartmet-layer-editor/config.json"), '{ "smartmet": "http://a:1" }');
    expect(defaultServer({ XDG_CONFIG_HOME: dir })).toEqual({ value: "http://a:1", source: path.join(dir, "smartmet-layer-editor/config.json") });
    expect(defaultServer({ XDG_CONFIG_HOME: dir, SLAYER_SMARTMET: " managed " })).toEqual({ value: "managed", source: "SLAYER_SMARTMET" });
  });

  it("missing file: none; a bad file is an error", () => {
    const dir = tmp();
    expect(defaultServer({ SLAYER_CONFIG: path.join(dir, "none.json") })).toBeUndefined();
    const f = path.join(dir, "c.json");
    for (const [text, msg] of [["[]", /expected an object/], ['{ "smartment": "x" }', /unknown setting "smartment"/], ['{ "smartmet": 1 }', /must be a URL/], ["{", /not valid JSON/]] as const) {
      fs.writeFileSync(f, text);
      expect(() => defaultServer({ SLAYER_CONFIG: f }), text).toThrow(msg);
    }
    expect(userConfigFile({ SLAYER_CONFIG: f })).toBe(f);
  });

  it("the GIS database and the region sources of the region picker", () => {
    const dir = tmp();
    const f = path.join(dir, "c.json");
    expect(regionConfig({ SLAYER_CONFIG: f })).toEqual({ sources: [] });
    const somalia = { id: "so-admin1", title: "Somalia regions", crs: "EPSG:32638", schema: "natural_earth", table: "admin_1_states_provinces",
      key: "adm1_code", name: "name", group: "admin", geom: "geom" };
    fs.writeFileSync(f, JSON.stringify({ smartmet: "http://a:1", gis: "gis_user@db:5444/gis", regionSources: [somalia] }));
    expect(defaultServer({ SLAYER_CONFIG: f })).toMatchObject({ value: "http://a:1" });
    expect(regionConfig({ SLAYER_CONFIG: f })).toEqual({ gis: "gis_user@db:5444/gis", sources: [somalia] });
    fs.writeFileSync(f, JSON.stringify({ regionSources: [{ id: "x" }] }));
    expect(() => regionConfig({ SLAYER_CONFIG: f })).toThrow(/regionSources\[0\]: "title" must be text/);
  });
});
