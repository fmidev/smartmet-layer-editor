import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFakeSmartmetd } from "./fake-smartmetd.js";
import { writeFixture } from "./fixture.js";

const root = path.resolve(import.meta.dirname, "../../..");
const cli = path.join(root, "packages/server/dist/cli.js");

beforeAll(() => {
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
}, 180_000);

// The user's own default server must not leak into the tests.
const isolated: NodeJS.ProcessEnv = { ...process.env, SLAYER_SMARTMET: "", SLAYER_CONFIG: path.join(os.tmpdir(), "smartmet-layer-editor-no-such-config.json") };

const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
});

function start(args: string[], env: NodeJS.ProcessEnv = {}): { child: ChildProcess; lines: Promise<string>; output(): string } {
  const child = spawn("node", [cli, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...isolated, SLAYER_NICE: "1", ...env } });
  children.push(child);
  let out = "";
  child.stdout!.on("data", (d: Buffer) => (out += d.toString()));
  child.stderr!.on("data", (d: Buffer) => (out += d.toString()));
  const lines = new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout; output: ${out}`)), 15_000);
    const check = () => {
      if (/Index ready in/.test(out)) {
        clearTimeout(t);
        resolve(out);
      }
    };
    child.stdout!.on("data", check);
  });
  return { child, lines, output: () => out };
}

describe("smartmet-layer-editor CLI", () => {
  it("rejects a missing conf", () => {
    const r = spawnSync("node", [cli, "--conf", path.join(os.tmpdir(), "smartmet-layer-editor-no-such-dir")], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    const r2 = spawnSync("node", [cli], { encoding: "utf8" });
    expect(r2.status).toBe(2);
  });

  it("rejects a bad --port", () => {
    const fx = writeFixture();
    try {
      for (const bad of ["65536", "-1", "1e3", "0x50", " 80", "80.0", "", "abc"]) {
        const r = spawnSync("node", [cli, "--conf", fx.conf, "--no-watch", `--port=${bad}`], { encoding: "utf8" });
        expect(r.status, bad).toBe(2);
        expect(r.stderr, bad).toContain(`Invalid --port ${bad}`);
      }
    } finally {
      fx.cleanup();
    }
  });

  it("rejects a --references that is not a directory", () => {
    const fx = writeFixture();
    try {
      const r = spawnSync("node", [cli, "--conf", fx.conf, "--no-watch", "--no-smartmet", "--references", path.join(fx.tmp, "nope")], { encoding: "utf8" });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("--references");
    } finally {
      fx.cleanup();
    }
  });

  it("rejects a --gis that is not [user@]host[:port]/database", () => {
    const fx = writeFixture();
    try {
      const r = spawnSync("node", [cli, "--conf", fx.conf, "--no-watch", "--no-smartmet", "--gis", "x; rm"], { encoding: "utf8" });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("--gis must be [user@]host[:port]/database");
    } finally {
      fx.cleanup();
    }
  });

  it("rejects a conf without roots", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-empty-"));
    try {
      const r = spawnSync("node", [cli, "--conf", dir], { encoding: "utf8" });
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/wms|dali|csection/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prints the URL and serves the API", async () => {
    const fx = writeFixture();
    try {
      const { child, lines } = start(["--conf", fx.conf, "--port", "0", "--no-watch", "--smartmet", "http://x"]);
      const out = await lines;
      expect(out).toContain("SmartMet Server: external http://x\n");
      const m = /Slayer: (http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+))/.exec(out);
      expect(m).not.toBeNull();
      const [, , port, token] = m!;
      expect(Number(port)).toBeGreaterThan(0);
      const ok = await fetch(`http://127.0.0.1:${port}/api/status?token=${token}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(ok.status).toBe(200);
      const denied = await fetch(`http://127.0.0.1:${port}/api/status`);
      expect(denied.status).toBeGreaterThanOrEqual(400);
      const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
    } finally {
      fx.cleanup();
    }
  });

  it("port in use", async () => {
    const fx = writeFixture();
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
    const port = (blocker.address() as net.AddressInfo).port;
    try {
      const r = spawnSync("node", [cli, "--conf", fx.conf, "--port", String(port), "--no-watch", "--no-smartmet"], { encoding: "utf8" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`Port ${port} is in use; try --port <other>`);
    } finally {
      blocker.close();
      fx.cleanup();
    }
  });

  it("default port in use falls back to a free port", async () => {
    const fx = writeFixture();
    // Hold 8765 (or find it already held by someone else): either way the default is taken.
    const blocker = net.createServer();
    await new Promise<void>((r) => {
      blocker.once("error", () => r());
      blocker.listen(8765, "127.0.0.1", r);
    });
    try {
      const { child, lines } = start(["--conf", fx.conf, "--no-watch", "--no-smartmet"]);
      const out = await lines;
      expect(out).toContain("Port 8765 is in use; using a free port");
      const m = /Slayer: http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+)/.exec(out);
      expect(m).not.toBeNull();
      expect(Number(m![1])).not.toBe(8765);
      const ok = await fetch(`http://127.0.0.1:${m![1]}/api/status`, { headers: { authorization: `Bearer ${m![2]}` } });
      expect(ok.status).toBe(200);
      const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
    } finally {
      blocker.close();
      fx.cleanup();
    }
  });

  it("no server given: no preview, with a hint", async () => {
    const fx = writeFixture();
    try {
      const { child, lines } = start(["--conf", fx.conf, "--port", "0", "--no-watch"]);
      const out = await lines;
      expect(out).toMatch(/SmartMet Server: off \(no SmartMet Server given: use --smartmet <url>.*SLAYER_SMARTMET.*--managed-smartmet\)/);
      child.kill("SIGTERM");
    } finally {
      fx.cleanup();
    }
  });

  it("SLAYER_SMARTMET gives the server; a bad value or file is refused without echoing it", async () => {
    const fx = writeFixture();
    try {
      const { child, lines } = start(["--conf", fx.conf, "--port", "0", "--no-watch"], { SLAYER_SMARTMET: "http://127.0.0.1:1" });
      expect(await lines).toContain("SmartMet Server: external http://127.0.0.1:1\n");
      child.kill("SIGTERM");
      const bad = spawnSync("node", [cli, "--conf", fx.conf, "--no-watch"], { encoding: "utf8", env: { ...isolated, SLAYER_SMARTMET: "http://u:secret@h:1" } });
      expect(bad.status).toBe(2);
      expect(bad.stderr).toContain("Invalid SLAYER_SMARTMET");
      expect(bad.stderr).not.toContain("secret");
      const file = path.join(fx.tmp, "config.json");
      fs.writeFileSync(file, '{ "smartmet": 8080 }');
      const badFile = spawnSync("node", [cli, "--conf", fx.conf, "--no-watch"], { encoding: "utf8", env: { ...isolated, SLAYER_CONFIG: file } });
      expect(badFile.status).toBe(2);
      expect(badFile.stderr).toContain("must be a URL");
    } finally {
      fx.cleanup();
    }
  });

  it("--managed-smartmet excludes --smartmet and --no-smartmet", () => {
    const fx = writeFixture();
    try {
      for (const other of [["--smartmet", "http://x"], ["--no-smartmet"]]) {
        const r = spawnSync("node", [cli, "--conf", fx.conf, "--no-watch", "--managed-smartmet", ...other], { encoding: "utf8", env: isolated });
        expect(r.status, other.join(" ")).toBe(2);
      }
    } finally {
      fx.cleanup();
    }
  });

  it("CLI prints the smartmet line", async () => {
    const fx = writeFixture();
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-fake-"));
    try {
      const bin = writeFakeSmartmetd(binDir);
      const { child, lines, output } = start(["--conf", fx.conf, "--port", "0", "--no-watch", "--smartmetd", bin], { FAKE_MODE: "ready" });
      await lines;
      for (let i = 0; i < 200 && !/SmartMet Server ready in/.test(output()); i++) await new Promise((r) => setTimeout(r, 50));
      const out = output();
      const m = /SmartMet Server: managed on (http:\/\/127\.0\.0\.1:\d+) \(roots (.*)\)/.exec(out);
      expect(m, out).not.toBeNull();
      expect(m![2]).toBe(`${fx.conf}/wms, ${fx.conf}/dali`);
      expect(out).toMatch(/SmartMet Server ready in \d+\.\d s/);
      expect(out).toContain(`Warning: smartmetd listens on all network interfaces (port ${new URL(m![1]).port}); it has no option to bind 127.0.0.1 only. Use --no-smartmet or --smartmet <url> if that is a problem.`);
      const [, port, token] = /Slayer: http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+)/.exec(out)!;
      const st = await (await fetch(`http://127.0.0.1:${port}/api/smartmet`, { headers: { authorization: `Bearer ${token}` } })).json();
      expect(st).toMatchObject({ mode: "managed", state: "ready", url: m![1] });
      const r = await fetch(`${m![1]}/wms?service=WMS&request=GetCapabilities&version=1.3.0`);
      expect(r.status).toBe(200);
      // the editor's exit stops the child
      const exited = new Promise<number | null>((res) => child.on("exit", (code) => res(code)));
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
      expect(() => process.kill(st.pid, 0)).toThrow();
    } finally {
      fs.rmSync(binDir, { recursive: true, force: true });
      fx.cleanup();
    }
  });

  it("missing binary → off with reason, editor runs", async () => {
    const fx = writeFixture();
    try {
      const missing = path.join(os.tmpdir(), "smartmet-layer-editor-no-such-smartmetd");
      const { child, lines } = start(["--conf", fx.conf, "--port", "0", "--no-watch", "--smartmetd", missing]);
      const out = await lines;
      expect(out).toContain(`SmartMet Server: off (smartmetd not found at ${missing}`);
      const [, port, token] = /Slayer: http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+)/.exec(out)!;
      const st = await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { authorization: `Bearer ${token}` } })).json();
      expect(st.smartmet).toMatchObject({ mode: "off", state: "off" });
      const exited = new Promise<number | null>((res) => child.on("exit", (code) => res(code)));
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
    } finally {
      fx.cleanup();
    }
  });

  it("--no-smartmet prints off; bad smartmet options are rejected", async () => {
    const fx = writeFixture();
    try {
      const { child, lines } = start(["--conf", fx.conf, "--port", "0", "--no-watch", "--no-smartmet"]);
      expect(await lines).toMatch(/^SmartMet Server: off$/m);
      const exited = new Promise((res) => child.on("exit", res));
      child.kill("SIGTERM");
      await exited;
      for (const bad of [
        ["--smartmet", "ftp://x"],
        ["--smartmet", "file:///etc"],
        ["--smartmet", "http://user:secret@x:8080"],
        ["--smartmet", "http://user@x"],
        ["--smartmet", "http://user:secret@host:99999"],
        ["--smartmet", "http://user:secret@[bad"],
        ["--smartmet", "https://u:secret@h/p?q=1"],
        ["--smartmet", "user:secret@host"],
        ["--smartmet", "not a url"],
        ["--smartmet", "http://x", "--no-smartmet"],
        ["--smartmet", "http://x", "--smartmetd", "/bin/true"],
        ["--smartmet-engines", path.join(fx.tmp, "nope")],
      ]) {
        const r = spawnSync("node", [cli, "--conf", fx.conf, "--no-watch", ...bad], { encoding: "utf8" });
        expect(r.status, bad.join(" ")).toBe(2);
        expect(r.stderr).not.toContain("secret");
        if (bad[1]?.includes("//") && bad[1].includes("@")) expect(r.stderr).toContain("a user name or password in the URL is not supported");
      }
    } finally {
      fx.cleanup();
    }
  }, 30_000);
  it("CLI prints the exit reason with the database hint", async () => {
    const fx = writeFixture();
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-fake-"));
    try {
      const bin = writeFakeSmartmetd(binDir);
      const { child, lines, output } = start(["--conf", fx.conf, "--port", "0", "--no-watch", "--smartmetd", bin], { FAKE_MODE: "dberror" });
      await lines;
      for (let i = 0; i < 200 && !/SmartMet Server exited/.test(output()); i++) await new Promise((r) => setTimeout(r, 50));
      expect(output()).toContain(
        "SmartMet Server exited with code 0 (Failed to open PostgreSQL connection to smartmet-test:5444/avi after 2 attempts: Connection error. The generated engine configs use the FMI test database (smartmet-test:5444); give your own engine configs with --smartmet-engines <dir> or use --smartmet <url>.); running without a preview",
      );
      const exited = new Promise((res) => child.on("exit", res));
      child.kill("SIGTERM");
      await exited;
    } finally {
      fs.rmSync(binDir, { recursive: true, force: true });
      fx.cleanup();
    }
  });
});
