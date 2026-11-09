// Repository linters (Task 2 of phase 5). The linters are the checkout's own (node_modules symlinked,
// read-only, from ~/wms-conf, with copies of its configuration); the tests are skipped with a message
// when they are not there. Nothing is written into ~/wms-conf: no cache, no output.
import { execFileSync, spawnSync } from "node:child_process";
import type { FastifyInstance } from "fastify";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { openCheckout } from "@smartmet-layer-editor/core";
import { createApp } from "../src/app.js";
import { confinedFs } from "../src/confine.js";
import { lintFiles, parseVnu, parseXmllint, wrapSvg } from "../src/lint.js";
import { newToken } from "../src/security.js";

const SOURCE = path.join(os.homedir(), "wms-conf");
const HAVE_TOOLS = fs.existsSync(path.join(SOURCE, "node_modules/.bin/eslint")) && fs.existsSync(path.join(SOURCE, "node_modules/.bin/stylelint"));
if (!HAVE_TOOLS) console.warn(`lint tests that need the checkout's linters are skipped: ${SOURCE}/node_modules is not there`);
const HAVE_XMLLINT = spawnSync("xmllint", ["--version"]).error === undefined;
const HAVE_JAVA = spawnSync("java", ["-version"]).error === undefined;
const HAVE_VNU = HAVE_JAVA && fs.existsSync(path.join(SOURCE, "node_modules/vnu-jar/build/dist/vnu.jar"));
const tooling = HAVE_TOOLS ? it : it.skip;

const token = newToken();
const GOOD_JSON = '{\n  "title": "Good",\n  "views": []\n}\n';
const BAD_JSON = '{\n    "title": "Bad",\n  "views": [],\n}\n';
const BAD_CSS = ".a {\n  colr: red;\n}\n";
const GOOD_CSS = ".a {\n  color: red;\n}\n";
const GOOD_XML = '<g id="a"><rect width="1" height="1"/></g>\n';
const BAD_XML = '<g id="a">\n  <rect></g>\n';
const BAD_SVG = '<g><rect width="1" height="1" bogus="x"/></g>\n';

const dirs: string[] = [];
const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

/** A checkout with the real linters' configuration; `tools: false` leaves node_modules out. */
function checkout(files: Record<string, string>, opts: { tools?: boolean } = {}): string {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-lint-")));
  dirs.push(tmp);
  const conf = path.join(tmp, "conf");
  fs.mkdirSync(conf);
  if (HAVE_TOOLS) {
    for (const f of ["package.json", ".eslintrc.json", ".stylelintrc.json", ".eslintignore"]) {
      if (fs.existsSync(path.join(SOURCE, f))) fs.copyFileSync(path.join(SOURCE, f), path.join(conf, f));
    }
    if (opts.tools !== false) fs.symlinkSync(path.join(SOURCE, "node_modules"), path.join(conf, "node_modules"));
  }
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(conf, rel)), { recursive: true });
    fs.writeFileSync(path.join(conf, rel), text);
  }
  return conf;
}
const open = (conf: string) => openCheckout(confinedFs(conf), conf);
const tool = (r: Awaited<ReturnType<typeof lintFiles>>, name: string) => r.tools.find((t) => t.name === name)!;

describe("lintFiles", () => {
  tooling("eslint problems mapped", async () => {
    const conf = checkout({ "wms/p/bad.json": BAD_JSON, "wms/p/good.json": GOOD_JSON });
    const r = await lintFiles(open(conf), ["wms/p/bad.json", "wms/p/good.json"]);
    expect(tool(r, "eslint")).toMatchObject({ available: true, ran: true });
    expect(r.problems.every((p) => p.file === "wms/p/bad.json" && p.tool === "eslint")).toBe(true);
    const indent = r.problems.find((p) => p.rule === "jsonc/indent");
    expect(indent).toMatchObject({ severity: "error", line: 2 });
    expect(indent?.column).toBeGreaterThan(0);
    expect(r.problems.some((p) => p.rule === "jsonc/comma-dangle" && p.line === 3)).toBe(true);
    // Nothing else is needed for these files.
    expect(tool(r, "stylelint")).toMatchObject({ ran: false });
    expect(tool(r, "stylelint").reason).toBeUndefined();
  });

  tooling("stylelint problems mapped", async () => {
    const conf = checkout({ "wms/p/bad.css": BAD_CSS, "wms/p/good.css": GOOD_CSS });
    const r = await lintFiles(open(conf), ["wms/p/bad.css", "wms/p/good.css"]);
    expect(tool(r, "stylelint")).toMatchObject({ available: true, ran: true });
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ file: "wms/p/bad.css", line: 2, severity: "error", rule: "property-no-unknown", tool: "stylelint" });
    expect(r.problems[0].column).toBe(3);
    expect(tool(r, "eslint").reason).toBeUndefined();
    // Nothing was written into the checkout (no cache).
    expect(fs.readdirSync(conf).sort()).toEqual([".eslintignore", ".eslintrc.json", ".stylelintrc.json", "node_modules", "package.json", "wms"].filter((f) => fs.existsSync(path.join(conf, f))).sort());
  });

  (HAVE_XMLLINT ? it : it.skip)("xmllint error mapped", async () => {
    const conf = checkout({ "wms/p/bad.svg": BAD_XML, "wms/p/good.svg": GOOD_XML, "wms/p/.hidden": "<<<", "wms/p/LICENSE": "<<<" });
    const r = await lintFiles(open(conf), ["wms/p/bad.svg", "wms/p/good.svg", "wms/p/.hidden", "wms/p/LICENSE"]);
    expect(tool(r, "xmllint")).toMatchObject({ available: true, ran: true });
    const mine = r.problems.filter((p) => p.tool === "xmllint");
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((p) => p.file === "wms/p/bad.svg" && p.severity === "error")).toBe(true);
    expect(mine[0].line).toBe(2);
  });

  (HAVE_VNU ? it : it.skip)("svg fragment validated", async () => {
    const conf = checkout({ "wms/p/frag.svg": BAD_SVG, "wms/p/ok.svg": GOOD_XML });
    const r = await lintFiles(open(conf), ["wms/p/frag.svg", "wms/p/ok.svg"]);
    expect(tool(r, "vnu")).toMatchObject({ available: true, ran: true });
    const mine = r.problems.filter((p) => p.tool === "vnu");
    expect(mine.some((p) => p.file === "wms/p/frag.svg" && p.line === 1)).toBe(true);
    // The wrapped copies were not left in the checkout.
    expect(fs.existsSync(path.join(conf, "wms/p/frag.svg.svg"))).toBe(false);
  });

  it("vnu and xmllint output parsed (no java needed)", () => {
    const wrapped = "/tmp/x";
    const out = JSON.stringify({
      messages: [
        { type: "error", message: "Bad attr", firstLine: 3, lastLine: 3, firstColumn: 4, url: `file:${wrapped}/wms/p/f.svg.svg` },
        { type: "info", subType: "warning", message: "Careful", lastLine: 5, firstColumn: 1, url: `file:${wrapped}/wms/p/f.svg.svg` },
        { type: "info", message: "fyi", lastLine: 5, url: `file:${wrapped}/wms/p/f.svg.svg` },
      ],
    });
    expect(parseVnu(out, wrapped)).toEqual([
      { file: "wms/p/f.svg", line: 1, column: 4, severity: "error", message: "Bad attr", tool: "vnu" },
      { file: "wms/p/f.svg", line: 3, column: 1, severity: "warning", message: "Careful", tool: "vnu" },
    ]);
    expect(parseVnu("not json", wrapped)).toBeUndefined();
    // A wrapper line has no line of its own; what cannot be tied to a file fails the run.
    expect(parseVnu(JSON.stringify({ messages: [{ type: "error", message: "x", firstLine: 2, firstColumn: 5, url: `file:${wrapped}/wms/p/f.svg.svg` }] }), wrapped)).toEqual([
      { file: "wms/p/f.svg", severity: "error", message: "x", tool: "vnu" },
    ]);
    expect(parseVnu(JSON.stringify({ messages: [{ type: "non-document-error", message: "boom" }] }), wrapped)).toBeUndefined();
    expect(parseVnu(JSON.stringify({ messages: [{ type: "error", message: "x", url: "file:/elsewhere/a.svg" }] }), wrapped)).toBeUndefined();
    expect(wrapSvg(Buffer.from("<g/>")).toString()).toBe('<?xml version="1.0" encoding="utf-8"?>\n<svg xmlns="http://www.w3.org/2000/svg">\n<g/></svg>\n');
    expect(parseXmllint("wms/p/a.svg:2: parser error : Opening and ending tag mismatch\n  <rect></g>\n          ^\n", "wms/p/a.svg")).toEqual([
      { file: "wms/p/a.svg", line: 2, column: 11, severity: "error", message: "parser error: Opening and ending tag mismatch", tool: "xmllint" },
    ]);
  });

  it("a tool that fails without a message, or skips a file, is not a pass", async () => {
    const conf = checkout({ "wms/p/a.json": GOOD_JSON, "wms/p/b.json": GOOD_JSON }, { tools: false });
    fs.mkdirSync(path.join(conf, "node_modules/.bin"), { recursive: true });
    // eslint that answers an empty list: the requested files are not in it.
    fs.writeFileSync(path.join(conf, "node_modules/.bin/eslint"), "#!/bin/sh\necho '[]'\nexit 0\n", { mode: 0o755 });
    const r = await lintFiles(open(conf), ["wms/p/a.json", "wms/p/b.json"]);
    expect(tool(r, "eslint")).toMatchObject({ ran: false });
    expect(tool(r, "eslint").reason).toMatch(/no result for 2/);
  });

  (HAVE_XMLLINT ? it : it.skip)("xmllint failing without output is an error", async () => {
    // An unreadable file: xmllint exits non-zero; whatever it says, a problem is reported.
    const conf = checkout({ "wms/p/a.svg": GOOD_XML });
    fs.chmodSync(path.join(conf, "wms/p/a.svg"), 0o000);
    const r = await lintFiles(open(conf), ["wms/p/a.svg"]);
    fs.chmodSync(path.join(conf, "wms/p/a.svg"), 0o600);
    if (process.getuid?.() !== 0) expect(r.problems.some((p) => p.tool === "xmllint" && p.severity === "error")).toBe(true);
  });

  it("missing tool is not a pass", async () => {
    const conf = checkout({ "wms/p/a.json": GOOD_JSON, "wms/p/a.css": GOOD_CSS }, { tools: false });
    const r = await lintFiles(open(conf), ["wms/p/a.json", "wms/p/a.css"]);
    for (const name of ["eslint", "stylelint"]) {
      expect(tool(r, name)).toMatchObject({ available: false, ran: false });
      expect(tool(r, name).reason).toMatch(/node_modules/);
    }
    expect(r.problems).toEqual([]);
    // A tool that is not needed is listed without a reason.
    expect(tool(r, "xmllint")).toMatchObject({ ran: false, available: HAVE_XMLLINT });
    expect(tool(r, "xmllint").reason).toBeUndefined();
    expect(tool(r, "vnu").reason).toBeUndefined();
  });

  it("xmllint not needed and not installed: listed as unavailable", async () => {
    const conf = checkout({ "wms/p/a.json": GOOD_JSON }, { tools: false });
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "slayer-nopath-"));
    dirs.push(empty);
    const saved = process.env.PATH;
    process.env.PATH = empty;
    try {
      const r = await lintFiles(open(conf), ["wms/p/a.json"]);
      expect(tool(r, "xmllint")).toEqual({ name: "xmllint", available: false, ran: false });
    } finally {
      process.env.PATH = saved;
    }
  });

  it("a crash of the tool is a reason, not a pass", async () => {
    const conf = checkout({ "wms/p/a.json": GOOD_JSON }, { tools: false });
    fs.mkdirSync(path.join(conf, "node_modules/.bin"), { recursive: true });
    fs.writeFileSync(path.join(conf, "node_modules/.bin/eslint"), "#!/bin/sh\necho boom >&2\nexit 2\n", { mode: 0o755 });
    const r = await lintFiles(open(conf), ["wms/p/a.json"]);
    expect(tool(r, "eslint")).toMatchObject({ available: true, ran: false });
    expect(tool(r, "eslint").reason).toMatch(/boom/);
  });

  tooling("only listed files linted", async () => {
    const conf = checkout({ "wms/p/bad.json": BAD_JSON, "wms/p/good.json": GOOD_JSON, "wms/p/bad.css": BAD_CSS, "README.md": "<<<" });
    const r = await lintFiles(open(conf), ["wms/p/good.json", "README.md", "../etc/passwd", "wms/p/missing.json"]);
    expect(r.problems).toEqual([]);
    expect(tool(r, "eslint")).toMatchObject({ ran: true });
    expect(tool(r, "stylelint").ran).toBe(false);
    expect(tool(r, "xmllint").ran).toBe(false);
  });
});

describe("commit gating with the real linters", () => {
  async function repoApp(files: Record<string, string>, tools = true) {
    const conf = checkout(files, { tools });
    const sh = (args: string[]) => execFileSync("git", args, { cwd: conf, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@e.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@e.invalid" } });
    fs.writeFileSync(path.join(conf, ".gitignore"), "node_modules\n");
    sh(["init", "-q", "-b", "main"]);
    sh(["add", "-A"]);
    sh(["commit", "-q", "-m", "initial"]);
    let port = 0;
    const { app } = await createApp({ conf, token, port: () => port, watch: false, log: () => {} });
    apps.push(app);
    await app.listen({ host: "127.0.0.1", port: 0 });
    port = (app.server.address() as AddressInfo).port;
    const call = async (method: string, p: string, body?: unknown) => {
      const headers: Record<string, string> = { authorization: `Bearer ${token}` };
      if (body !== undefined) headers["content-type"] = "application/json";
      const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: (await r.json()) as any };
    };
    return { conf, sh, call };
  }

  tooling("commit blocked on error", async () => {
    const { conf, sh, call } = await repoApp({ "wms/p/a.css": GOOD_CSS });
    fs.writeFileSync(path.join(conf, "wms/p/a.css"), BAD_CSS);
    const head = sh(["rev-parse", "HEAD"]).trim();
    const r = await call("POST", "/api/git/commit", { files: ["wms/p/a.css"], message: "m" });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("lint");
    expect(r.body.lint.problems[0]).toMatchObject({ file: "wms/p/a.css", rule: "property-no-unknown" });
    expect(sh(["rev-parse", "HEAD"]).trim()).toBe(head);
    // The lint routes.
    const l = await call("POST", "/api/lint", { files: ["wms/p/a.css"] });
    expect(l.status).toBe(200);
    expect(l.body.problems).toHaveLength(1);
    const c = await call("GET", "/api/lint/changed");
    expect(c.status).toBe(200);
    expect(c.body.problems).toHaveLength(1);
    expect((await call("POST", "/api/lint", { files: "x" })).status).toBe(400);
  });

  tooling("override allows commit", async () => {
    const { conf, sh, call } = await repoApp({ "wms/p/a.css": GOOD_CSS });
    fs.writeFileSync(path.join(conf, "wms/p/a.css"), BAD_CSS);
    const r = await call("POST", "/api/git/commit", { files: ["wms/p/a.css"], message: "fix it", overrideLint: true });
    expect(r.status).toBe(200);
    expect(sh(["log", "-1", "--format=%B"]).trim()).toBe("fix it");
  });

  tooling("a missing linter blocks the commit", async () => {
    const { conf, call } = await repoApp({ "wms/p/a.css": GOOD_CSS }, false);
    fs.writeFileSync(path.join(conf, "wms/p/a.css"), GOOD_CSS + ".b { color: blue; }\n");
    const r = await call("POST", "/api/git/commit", { files: ["wms/p/a.css"], message: "m" });
    expect(r.status).toBe(422);
    expect(r.body.lint.tools.find((t: any) => t.name === "stylelint")).toMatchObject({ available: false, ran: false });
  });
});
