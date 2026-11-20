import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SmartmetStatusDto } from "../src/dto.js";
import { allInterfacesNote, childEnv, DB_HINT, findSmartmetd, generateConfig, SmartmetManager, type ManagerOptions } from "../src/smartmetd.js";
import { isProbeFilename } from "@smartmet-layer-editor/core";
import { checkRoots } from "../src/rootcheck.js";
import { writeFakeSmartmetd } from "./fake-smartmetd.js";
import { writeFixture } from "./fixture.js";

process.env.SLAYER_NICE = "1";


let bin: string;
let binDir: string;
const managers: SmartmetManager[] = [];
const fixtures: { cleanup(): void }[] = [];

beforeAll(() => {
  binDir = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-fake-"));
  bin = writeFakeSmartmetd(binDir);
});
afterEach(async () => {
  for (const m of managers.splice(0)) await m.stop();
  for (const f of fixtures.splice(0)) f.cleanup();
});
afterAll(() => fs.rmSync(binDir, { recursive: true, force: true }));

const FAST: ManagerOptions = { pollMs: 50, readyTimeoutMs: 10_000, killMs: 500, preload: null };

function fixture() {
  const fx = writeFixture();
  fixtures.push(fx);
  return fx;
}

function managed(conf: string, mode: string, extra: ManagerOptions = {}, engines?: string): SmartmetManager {
  const m = new SmartmetManager(
    { mode: "managed", conf, binary: bin, ...(engines !== undefined ? { engines } : {}) },
    { ...FAST, env: { ...process.env, FAKE_MODE: mode }, ...extra },
  );
  managers.push(m);
  return m;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("SmartmetManager (fake smartmetd)", () => {
  it("managed start ready", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "ready");
    const seen: SmartmetStatusDto["state"][] = [];
    m.onChange((s) => seen.push(s.state));
    await m.start();
    const s = m.status();
    expect(s).toMatchObject({ mode: "managed", state: "ready", roots: ["wms", "dali"] });
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(m.baseUrl()).toBe(s.url);
    expect(seen).toEqual(["starting", "ready"]);
    expect(s.log).toContain("Using root <checkout>/wms");
    expect(s.log!.join("\n")).not.toContain(fx.conf);
    const r = await fetch(`${s.url}/wms?service=WMS&request=GetCapabilities&version=1.3.0`);
    expect(r.status).toBe(200);
  });

  it("exit is reported", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "exit");
    await m.start();
    const s = m.status();
    expect(s).toMatchObject({ mode: "managed", state: "exited", exitCode: 3 });
    expect(s.log).toContain("Error: cannot read <checkout>/dali/customers");
    expect(s.log!.join("\n")).not.toContain(fx.conf);
    expect(m.baseUrl()).toBeUndefined();
  });

  it("readiness timeout kills the child and reports exited", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "slow", { readyTimeoutMs: 600 });
    await m.start();
    const s = m.status();
    expect(s.state).toBe("exited");
    expect(s.reason).toMatch(/not ready within/);
    expect(alive(s.pid!)).toBe(false);
  });

  it("restart", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "ready");
    await m.start();
    const first = m.status();
    await m.restart();
    const second = m.status();
    expect(second.state).toBe("ready");
    expect(second.pid).not.toBe(first.pid);
    expect(alive(first.pid!)).toBe(false);
  });

  it("stop kills child and removes the temporary directory", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "stubborn");
    await m.start();
    const s = m.status();
    expect(s.state).toBe("ready");
    const dir = m.configDir()!;
    expect(fs.existsSync(dir)).toBe(true);
    const t0 = Date.now();
    await m.stop();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(400); // SIGTERM ignored: SIGKILL after killMs
    expect(alive(s.pid!)).toBe(false);
    expect(fs.existsSync(dir)).toBe(false);
    expect(m.status()).toMatchObject({ state: "off" });
  });

  it("killSync kills the child at once (process exit)", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "stubborn");
    await m.start();
    const { pid } = m.status();
    const dir = m.configDir()!;
    m.killSync();
    await new Promise((r) => setTimeout(r, 200));
    expect(alive(pid!)).toBe(false);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("runs the binary under nice with the generated config and port", async () => {
    const fx = fixture();
    const args = path.join(binDir, "args.json");
    const m = managed(fx.conf, "ready", { env: { ...process.env, FAKE_MODE: "ready", FAKE_ARGS: args } });
    await m.start();
    const got = JSON.parse(fs.readFileSync(args, "utf8")) as { argv: string[]; cwd: string };
    const dir = m.configDir()!;
    expect(got.argv).toEqual(["--configfile", path.join(dir, "reactor.conf"), "--port", new URL(m.baseUrl()!).port]);
    expect(fs.realpathSync(got.cwd)).toBe(fs.realpathSync(dir));
    const nice = Number(execFileSync("ps", ["-o", "ni=", "-p", String(m.status().pid)], { encoding: "utf8" }).trim());
    expect(nice).toBeGreaterThanOrEqual(10);
  });

  it("missing binary → off with reason", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "ready");
    const missing = new SmartmetManager({ mode: "managed", conf: fx.conf, binary: path.join(binDir, "nope") }, FAST);
    managers.push(missing, m);
    await missing.start();
    expect(missing.status()).toMatchObject({ mode: "off", state: "off" });
    expect(missing.status().reason).toMatch(/smartmetd not found/);
    expect(missing.baseUrl()).toBeUndefined();
  });

  it("no wms or dali root → off with reason", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-csection-"));
    fs.mkdirSync(path.join(dir, "csection"));
    fixtures.push({ cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) });
    const m = managed(dir, "ready");
    await m.start();
    expect(m.status()).toMatchObject({ mode: "off", state: "off" });
    expect(m.status().reason).toMatch(/no wms\/ or dali\//);
  });

  it("off mode", async () => {
    const m = new SmartmetManager({ mode: "off", reason: "--no-smartmet" });
    await m.start();
    expect(m.status()).toEqual({ mode: "off", state: "off", reason: "--no-smartmet" });
  });
});

describe("generated configuration", () => {
  it("generated config points at the checkout roots and a temp cache", () => {
    const fx = fixture();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-gen-"));
    fixtures.push({ cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) });
    const before = execFileSync("find", [fx.conf, "-printf", "%p %s %T@\n"], { encoding: "utf8" });
    const { roots } = generateConfig({ conf: fx.conf, dir });
    expect(roots).toEqual(["wms", "dali"]);
    const wms = fs.readFileSync(path.join(dir, "wms.conf"), "utf8");
    expect(wms).toContain(`root = "${fx.conf}/dali";`);
    expect(wms).toMatch(new RegExp(`^\\s*root\\s*=\\s*"${fx.conf}/wms";`, "m"));
    expect(wms).toContain(`directory = "${dir}/cache";`);
    expect(wms).toMatch(/update_interval = 15;/);
    expect(fs.statSync(path.join(dir, "cache")).isDirectory()).toBe(true);
    const reactor = fs.readFileSync(path.join(dir, "reactor.conf"), "utf8");
    for (const name of ["wms", "querydata", "geonames", "contour", "gis", "avi"]) {
      expect(reactor).toContain(`configfile = "${dir}/${name}.conf"`);
      expect(fs.existsSync(path.join(dir, `${name}.conf`))).toBe(true);
    }
    const gis = fs.readFileSync(path.join(dir, "gis.conf"), "utf8");
    const crs = /crsDefinitionDir = "([^"]+)"/.exec(gis)![1];
    expect(fs.existsSync(path.join(crs, "4326.conf"))).toBe(true);
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith(".conf")) expect(fs.readFileSync(path.join(dir, f), "utf8"), f).not.toMatch(/@[A-Z_]+@/);
    }
    // the checkout is never written
    expect(execFileSync("find", [fx.conf, "-printf", "%p %s %T@\n"], { encoding: "utf8" })).toBe(before);
  });

  it("a missing root points at an empty directory and is not listed", () => {
    const fx = fixture();
    fs.rmSync(path.join(fx.conf, "dali"), { recursive: true });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-gen-"));
    fixtures.push({ cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) });
    const { roots } = generateConfig({ conf: fx.conf, dir });
    expect(roots).toEqual(["wms"]);
    const dali = /^root = "([^"]+)";/m.exec(fs.readFileSync(path.join(dir, "wms.conf"), "utf8"))![1];
    expect(dali.startsWith(dir)).toBe(true);
    expect(fs.readdirSync(dali)).toEqual([]);
  });

  it("paths are escaped for libconfig", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-gen-"));
    fixtures.push({ cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) });
    const conf = path.join(tmp, 'we"ird\\conf');
    fs.mkdirSync(path.join(conf, "wms"), { recursive: true });
    const dir = path.join(tmp, "gen");
    fs.mkdirSync(dir);
    generateConfig({ conf, dir });
    expect(fs.readFileSync(path.join(dir, "wms.conf"), "utf8")).toContain(`we\\"ird\\\\conf/wms`);
  });

  it("engine overrides replace generated files", () => {
    const fx = fixture();
    const engines = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-engines-"));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-gen-"));
    fixtures.push({ cleanup: () => (fs.rmSync(engines, { recursive: true, force: true }), fs.rmSync(dir, { recursive: true, force: true })) });
    fs.writeFileSync(path.join(engines, "querydata.conf"), "producers = [];\n");
    fs.writeFileSync(path.join(engines, "gis.conf"), "crsDefinitionDir = \"gis\";\n");
    fs.writeFileSync(path.join(engines, "unrelated.conf"), "x = 1;\n");
    generateConfig({ conf: fx.conf, dir, engines });
    const reactor = fs.readFileSync(path.join(dir, "reactor.conf"), "utf8");
    expect(reactor).toContain(`querydata: { configfile = "${engines}/querydata.conf"; }`);
    expect(reactor).toContain(`gis:       { configfile = "${engines}/gis.conf"; }`);
    expect(reactor).toContain(`geonames:  { configfile = "${dir}/geonames.conf"; }`);
    expect(fs.existsSync(path.join(dir, "querydata.conf"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "gis.conf"))).toBe(false);
  });

  it("engine overrides: the child runs in that directory", async () => {
    const fx = fixture();
    const engines = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-engines-"));
    fixtures.push({ cleanup: () => fs.rmSync(engines, { recursive: true, force: true }) });
    const args = path.join(binDir, "args2.json");
    const m = managed(fx.conf, "ready", { env: { ...process.env, FAKE_MODE: "ready", FAKE_ARGS: args } }, engines);
    await m.start();
    const got = JSON.parse(fs.readFileSync(args, "utf8")) as { cwd: string };
    expect(fs.realpathSync(got.cwd)).toBe(fs.realpathSync(engines));
  });

  it("LD_PRELOAD is merged and only used when the file exists", () => {
    const real = bin;
    expect(childEnv({ A: "1" }, real).LD_PRELOAD).toBe(real);
    expect(childEnv({ LD_PRELOAD: "/x.so" }, real).LD_PRELOAD).toBe(`/x.so:${real}`);
    expect(childEnv({ LD_PRELOAD: `/x.so:${real}` }, real).LD_PRELOAD).toBe(`/x.so:${real}`);
    expect(childEnv({ A: "1" }, path.join(binDir, "missing.so")).LD_PRELOAD).toBeUndefined();
    expect(childEnv({ A: "1" }, null).LD_PRELOAD).toBeUndefined();
  });

  it("findSmartmetd: explicit path, PATH, fallback", () => {
    expect(findSmartmetd(bin, {})).toBe(bin);
    expect(findSmartmetd(path.join(binDir, "nope"), {})).toBeUndefined();
    expect(findSmartmetd(undefined, { PATH: `/nonexistent:${binDir}` }, "/nonexistent/smartmetd")).toBe(bin);
    expect(findSmartmetd(undefined, { PATH: "/nonexistent" }, bin)).toBe(bin);
    expect(findSmartmetd(undefined, { PATH: "/nonexistent" }, "/nonexistent/smartmetd")).toBeUndefined();
  });
});

describe("external server", () => {
  it("external unreachable", async () => {
    // A port that was free a moment ago: nothing listens there.
    const probe = http.createServer();
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
    const port = (probe.address() as { port: number }).port;
    await new Promise((r) => probe.close(r));
    const m = new SmartmetManager({ mode: "external", url: `http://127.0.0.1:${port}/` }, { healthMs: 100 });
    managers.push(m);
    await m.start();
    expect(m.status()).toMatchObject({ mode: "external", state: "unreachable", url: `http://127.0.0.1:${port}` });
    expect(m.status().reason).toMatch(/roots not verified/);
    expect(m.baseUrl()).toBe(`http://127.0.0.1:${port}`);
  });

  it("external reachable, then unreachable", async () => {
    const srv = http.createServer((_q, s) => s.writeHead(404).end());
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    const m = new SmartmetManager({ mode: "external", url: `http://127.0.0.1:${port}` }, { healthMs: 100 });
    managers.push(m);
    const states: string[] = [];
    m.onChange((s) => states.push(s.state));
    await m.start();
    expect(m.status().state).toBe("ready");
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
    await new Promise((r) => setTimeout(r, 500));
    expect(m.status().state).toBe("unreachable");
    expect(states).toEqual(["ready", "unreachable"]);
  });
});

// Opt-in: the installed smartmetd against a fixture checkout copy (never ~/wms-conf).
describe.runIf(process.env.SMARTMETD_REAL === "1")("real smartmetd", () => {
  it("real smartmetd publishes the root check's probe; another checkout is a mismatch", async () => {
    const fx = fixture();
    const other = fixture();
    // The server rejects every layer of a customer without these (real checkouts have them).
    for (const c of [fx, other]) for (const t of ["symbol", "isoband", "isoline"]) c.write(`wms/legends/templates/${t}.json`, "{}\n");
    const m = new SmartmetManager({ mode: "managed", conf: fx.conf }, { readyTimeoutMs: 120_000 });
    managers.push(m);
    await m.start();
    const url = m.status().url!;
    expect(m.status().state).toBe("ready");
    const t0 = Date.now();
    const ok = await checkRoots(url, fx.conf, new AbortController().signal, { pollMs: 1000 });
    console.log(`root check verified in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    expect(ok).toEqual({ result: "verified" });
    const bad = await checkRoots(url, other.conf, new AbortController().signal, { pollMs: 1000, timeoutMs: 20_000 });
    expect(bad.result).toBe("mismatch");
    for (const c of [fx.conf, other.conf]) expect(fs.readdirSync(path.join(c, "wms/customers/fmi/products")).some(isProbeFilename)).toBe(false);
    await m.stop();
  }, 300_000);

  it("real smartmetd starts and answers GetCapabilities", async () => {
    const fx = fixture();
    const m = new SmartmetManager({ mode: "managed", conf: fx.conf }, { readyTimeoutMs: 120_000 });
    managers.push(m);
    const t0 = Date.now();
    await m.start();
    const s = m.status();
    if (s.state !== "ready") console.log(s.log?.join("\n"));
    expect(s.state).toBe("ready");
    const seconds = (Date.now() - t0) / 1000;
    const rss = /VmRSS:\s+(\d+) kB/.exec(fs.readFileSync(`/proc/${s.pid}/status`, "utf8"))?.[1];
    console.log(`real smartmetd pid ${s.pid}: ready in ${seconds.toFixed(1)} s, RSS ${Math.round(Number(rss) / 1024)} MB`);
    const r = await fetch(`${s.url}/wms?service=WMS&request=GetCapabilities&version=1.3.0`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("WMS_Capabilities");
    const pid = s.pid!;
    await m.stop();
    expect(alive(pid)).toBe(false);
  }, 180_000);
});

describe("/api/smartmet routes", () => {
  it("status, restart and smartmet events", async () => {
    const { createApp } = await import("../src/app.js");
    const { newToken } = await import("../src/security.js");
    const fx = fixture();
    const m = managed(fx.conf, "ready");
    const token = newToken();
    let port = 0;
    const { app } = await createApp({ conf: fx.conf, token, port: () => port, watch: false, smartmet: m });
    try {
      await app.listen({ host: "127.0.0.1", port: 0 });
      port = (app.server.address() as { port: number }).port;
      const base = `http://127.0.0.1:${port}`;
      const auth = { authorization: `Bearer ${token}` };
      await m.start();
      const st = await (await fetch(`${base}/api/status`, { headers: auth })).json();
      expect(st.smartmet).toMatchObject({ mode: "managed", state: "ready" });
      const sm = await (await fetch(`${base}/api/smartmet`, { headers: auth })).json();
      expect(sm.pid).toBe(m.status().pid);

      const ctl = new AbortController();
      const ev = await fetch(`${base}/api/events?token=${token}`, { signal: ctl.signal });
      const reader = ev.body!.getReader();
      let text = "";
      const sawReady = (async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          text += new TextDecoder().decode(value);
          if (/"type":"smartmet","status":\{[^}]*"state":"ready"/.test(text)) return;
        }
      })();
      const first = m.status().pid;
      const r = await fetch(`${base}/api/smartmet/restart`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{}" });
      expect(r.status).toBe(202);
      await sawReady;
      ctl.abort();
      expect(text).toContain('"type":"smartmet"');
      for (const l of text.split("\n").filter((l) => l.includes('"type":"smartmet"'))) {
        const e = JSON.parse(l.slice("data: ".length));
        expect(e.status.log).toBeUndefined();
        expect(e.status.errors).toBeUndefined();
      }
      expect(m.status().state).toBe("ready");
      expect(m.status().pid).not.toBe(first);
      expect(alive(first!)).toBe(false);
    } finally {
      const pid = m.status().pid;
      await app.close();
      expect(pid === undefined || !alive(pid)).toBe(true);
    }
  });

  it("restart is refused unless managed; the default is off", async () => {
    const { createApp } = await import("../src/app.js");
    const { newToken } = await import("../src/security.js");
    const fx = fixture();
    const token = newToken();
    let port = 0;
    const { app } = await createApp({ conf: fx.conf, token, port: () => port, watch: false });
    try {
      await app.listen({ host: "127.0.0.1", port: 0 });
      port = (app.server.address() as { port: number }).port;
      const base = `http://127.0.0.1:${port}`;
      const auth = { authorization: `Bearer ${token}` };
      const sm = await (await fetch(`${base}/api/smartmet`, { headers: auth })).json();
      expect(sm).toMatchObject({ mode: "off", state: "off" });
      const r = await fetch(`${base}/api/smartmet/restart`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{}" });
      expect(r.status).toBe(409);
    } finally {
      await app.close();
    }
  });
});

describe("start is idempotent", () => {
  it("a second start leaves the running child alone; start after an exit cleans up the old run", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "ready");
    await m.start();
    const { pid } = m.status();
    await m.start();
    expect(m.status().pid).toBe(pid);
    expect(m.status().state).toBe("ready");
    const dir = m.configDir()!;
    process.kill(pid!, "SIGKILL");
    for (let i = 0; i < 100 && m.status().state !== "exited"; i++) await new Promise((r) => setTimeout(r, 20));
    expect(m.status()).toMatchObject({ state: "exited", reason: "killed by SIGKILL" });
    await m.start();
    expect(m.status().state).toBe("ready");
    expect(m.status().pid).not.toBe(pid);
    expect(fs.existsSync(dir)).toBe(false);
  });
});

describe("fix round 1", () => {
  it("a database error early in a long output is the reason, with the hint", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "dberror");
    await m.start();
    const s = m.status();
    expect(s).toMatchObject({ state: "exited", exitCode: 0 });
    const line = "Failed to open PostgreSQL connection to smartmet-test:5444/avi after 2 attempts: Connection error";
    expect(s.reason).toBe(`${line}. ${DB_HINT}`);
    expect(s.errors).toEqual([line, "EXCEPTION Operation failed"]);
    expect(s.log).toHaveLength(40);
    expect(s.log).not.toContain(line);
    expect(s.log!.join("\n")).not.toContain("\x1b");
  });

  it("a clean exit before readiness is exited with a reason", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "exit");
    await m.start();
    expect(m.status().reason).toBe("Error: cannot read <checkout>/dali/customers");
  });

  it("long lines are cut; the checkout path is redacted only as a whole path", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "longline");
    await m.start();
    const s = m.status();
    expect(s.exitCode).toBe(4);
    expect(s.log!.filter((l) => l.startsWith("xxx")).map((l) => l.length)).toEqual([8192, 8192, 20000 - 2 * 8192]);
    expect(s.reason).toBe(`Error: after a long line in <checkout>/dali/x ${fx.conf}-sibling ${fx.conf}.d in <checkout>.`);
  });

  it("managed status carries the all-interfaces note", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "ready");
    await m.start();
    const s = m.status();
    expect(s.note).toBe(allInterfacesNote(Number(new URL(s.url!).port)));
    expect(s.note).toMatch(/all network interfaces/);
  });

  it("a path containing $( is refused", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-shell-"));
    fixtures.push({ cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) });
    const conf = path.join(tmp, "co$(touch x)");
    fs.mkdirSync(path.join(conf, "wms"), { recursive: true });
    const m = managed(conf, "ready");
    await m.start();
    expect(m.status()).toMatchObject({ mode: "off", state: "off" });
    expect(m.status().reason).toContain("contains '$(' which smartmetd would expand");
    const engines = path.join(tmp, "e$(x)");
    fs.mkdirSync(engines);
    const fx = fixture();
    const m2 = managed(fx.conf, "ready", {}, engines);
    await m2.start();
    expect(m2.status().reason).toContain("contains '$('");
    const m3 = managed(fx.conf, "ready", { templates: engines });
    await m3.start();
    expect(m3.status().reason).toContain("contains '$('");
    const dir = path.join(tmp, "gen");
    fs.mkdirSync(dir);
    expect(() => generateConfig({ conf, dir })).toThrow(/\$\(/);
  });

  it("unknown template tokens are refused before substitution", () => {
    const fx = fixture();
    const templates = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-tpl-"));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-gen-"));
    fixtures.push({ cleanup: () => (fs.rmSync(templates, { recursive: true, force: true }), fs.rmSync(dir, { recursive: true, force: true })) });
    // A checkout path that looks like a token is substituted, not mistaken for one.
    fs.cpSync(path.join(import.meta.dirname, "../smartmetd"), templates, { recursive: true });
    const conf = path.join(dir, "@NOPE@");
    fs.mkdirSync(path.join(conf, "wms"), { recursive: true });
    const out = path.join(dir, "out");
    fs.mkdirSync(out);
    expect(() => generateConfig({ conf, dir: out, templates })).not.toThrow();
    fs.appendFileSync(path.join(templates, "wms.conf.in"), "x = \"@BOGUS@\";\n");
    expect(() => generateConfig({ conf: fx.conf, dir: out, templates })).toThrow(/unknown token @BOGUS@/);
  });

  it("a temporary directory inside the checkout is refused", async () => {
    const fx = fixture();
    const inside = path.join(fx.conf, "tmp");
    fs.mkdirSync(inside);
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = inside;
    try {
      const m = managed(fx.conf, "ready");
      await m.start();
      expect(m.status()).toMatchObject({ mode: "off", state: "off" });
      expect(m.status().reason).toMatch(/inside the checkout/);
      expect(fs.readdirSync(inside)).toEqual([]);
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
  });

  it("two concurrent restarts leave one child", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "ready");
    await m.start();
    const first = m.status().pid!;
    const pids: number[] = [];
    m.onChange((s) => {
      if (s.state === "starting" && s.pid !== undefined) pids.push(s.pid);
    });
    await Promise.all([m.restart(), m.restart()]);
    expect(m.status().state).toBe("ready");
    expect(pids).toHaveLength(1);
    expect(alive(first)).toBe(false);
    expect(alive(pids[0])).toBe(true);
  });

  it("fix round 2: a crash after ready is explained by later lines, not startup warnings", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "crashlater");
    await m.start();
    expect(m.status().state).toBe("ready");
    expect(m.status().note).toMatch(/all network interfaces/);
    for (let i = 0; i < 100 && m.status().state !== "exited"; i++) await new Promise((r) => setTimeout(r, 20));
    expect(m.status()).toMatchObject({ state: "exited", exitCode: 5, reason: "Error: late crash" });
    expect(m.status().note).toBeUndefined();
    const m2 = managed(fx.conf, "silentcrash");
    await m2.start();
    for (let i = 0; i < 100 && m2.status().state !== "exited"; i++) await new Promise((r) => setTimeout(r, 20));
    expect(m2.status()).toMatchObject({ state: "exited", exitCode: 6, reason: "exited with code 6" });
  });

  it("fix round 2: the first database line is kept beyond the cap and is the reason", async () => {
    const fx = fixture();
    const m = managed(fx.conf, "manyerrors");
    await m.start();
    const s = m.status();
    expect(s.errors).toHaveLength(21);
    expect(s.errors![20]).toBe('could not translate host name "smartmet-test" to address');
    expect(s.reason).toBe(`could not translate host name "smartmet-test" to address. ${DB_HINT}`);
  });

  it("fix round 2: the inside-checkout check uses real paths", async () => {
    const fx = fixture();
    fs.mkdirSync(path.join(fx.conf, "tmp"));
    const link = path.join(fx.tmp, "tmp-link");
    fs.symlinkSync(path.join(fx.conf, "tmp"), link);
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = link;
    try {
      const m = managed(fx.conf, "ready");
      await m.start();
      expect(m.status().reason).toMatch(/inside the checkout/);
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
  });
});
