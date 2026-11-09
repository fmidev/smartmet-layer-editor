import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFixture } from "./fixture.js";

const root = path.resolve(import.meta.dirname, "../../..");
const cli = path.join(root, "packages/server/dist/cli.js");

beforeAll(() => {
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
}, 180_000);

const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
});

function start(args: string[]): { child: ChildProcess; lines: Promise<string>; output(): string } {
  const child = spawn("node", [cli, ...args], { stdio: ["ignore", "pipe", "pipe"] });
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
      expect(out).toMatch(/Preview arrives in a later version; --smartmet is ignored for now/);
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
      const r = spawnSync("node", [cli, "--conf", fx.conf, "--port", String(port), "--no-watch"], { encoding: "utf8" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`Port ${port} is in use; try --port <other>`);
    } finally {
      blocker.close();
      fx.cleanup();
    }
  });
});
