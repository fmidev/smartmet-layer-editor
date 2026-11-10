// Git helpers (Task 1 of phase 5). Every test uses its own temporary repository with a temporary
// bare repository as `origin`; nothing touches a network remote or the user's git configuration.
import { execFileSync } from "node:child_process";
import type { FastifyInstance } from "fastify";
import * as fs from "node:fs";
import * as net from "node:net";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import * as http from "node:http";
import * as os from "node:os";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppOptions } from "../src/app.js";
import type { EventDto, GitStatusDto, LintResultDto } from "../src/dto.js";
import type { CheckoutState } from "../src/state.js";
import { lintBlocks, prUrlOf, webUrlOf, type GitService } from "../src/git.js";
import { newToken } from "../src/security.js";
import { CSS, writeFixture } from "./fixture.js";

const token = newToken();
const TEMP_CSS = "wms/customers/fmi/layers/temp.css";
const SHARED_CSS = "wms/resources/shared.css";
const DALI = "dali/customers/fmi/products/d.json";
const NEW_CSS = "wms/customers/fmi/layers/new.css";

const GIT_ENV = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "SSH_ASKPASS", "GIT_ASKPASS", "DISPLAY", "SSH_ASKPASS_REQUIRE"];
const savedEnv = Object.fromEntries(GIT_ENV.map((k) => [k, process.env[k]]));
afterAll(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

beforeAll(() => {
  // Independent of the user's git configuration (signing, hooks paths, default branch …).
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_AUTHOR_NAME = "Test";
  process.env.GIT_AUTHOR_EMAIL = "test@example.invalid";
  process.env.GIT_COMMITTER_NAME = "Test";
  process.env.GIT_COMMITTER_EMAIL = "test@example.invalid";
});

interface Env {
  fx: ReturnType<typeof writeFixture>;
  conf: string;
  origin: string;
  app: FastifyInstance;
  git: GitService;
  state: CheckoutState;
  base: string;
  /** runs git in `cwd` (default: the checkout) */
  sh(args: string[], cwd?: string): string;
  read(rel: string): string;
  call(method: string, p: string, body?: unknown): Promise<{ status: number; body: any; text: string }>;
}

const envs: Env[] = [];
afterEach(async () => {
  for (const e of envs.splice(0)) {
    await e.app.close();
    e.fx.cleanup();
  }
});

/**
 * The fixture checkout as a repository (with README.md outside the roots), committed on main and
 * pushed to a bare origin whose HEAD is main. `repo: false` leaves it without git.
 */
async function setup(opts: { repo?: boolean; app?: Partial<AppOptions> } = {}): Promise<Env> {
  const fx = writeFixture();
  const conf = fx.conf;
  const origin = path.join(fx.tmp, "origin.git");
  const sh = (args: string[], cwd = conf) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (opts.repo !== false) {
    fx.write("README.md", "readme\n");
    sh(["init", "-q", "-b", "main"]);
    sh(["add", "-A"]);
    sh(["commit", "-q", "-m", "initial"]);
    sh(["init", "-q", "--bare", "-b", "main", origin], fx.tmp);
    sh(["remote", "add", "origin", origin]);
    sh(["push", "-q", "-u", "origin", "main"]);
    sh(["remote", "set-head", "origin", "main"]);
  }
  let port = 0;
  const { app, git, state } = await createApp({ conf, token, port: () => port, watch: false, log: () => {}, ...opts.app });
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, p: string, body?: unknown) => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(`${base}${p}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: r.status, body: parsed, text };
  };
  const e: Env = { fx, conf, origin, app, git, state, base, sh, read: (rel) => fs.readFileSync(path.join(conf, rel), "utf8"), call };
  envs.push(e);
  return e;
}

/** A clone of origin that commits `rel` = `text` on `branch` (default main, which must exist on origin) and pushes it. */
function pushFromElsewhere(e: Env, rel: string, text: string, branch = "main"): string {
  const other = fs.mkdtempSync(path.join(e.fx.tmp, "other-"));
  e.sh(["clone", "-q", e.origin, other], e.fx.tmp);
  e.sh(["switch", "-q", branch], other);
  fs.mkdirSync(path.dirname(path.join(other, rel)), { recursive: true });
  fs.writeFileSync(path.join(other, rel), text);
  e.sh(["add", "--", rel], other);
  e.sh(["commit", "-q", "-m", `elsewhere ${rel}`], other);
  e.sh(["push", "-q", "origin", `HEAD:refs/heads/${branch}`], other);
  return e.sh(["rev-parse", "HEAD"], other).trim();
}

const status = async (e: Env) => (await e.call("GET", "/api/git/status")).body as GitStatusDto;
const write = (e: Env, rel: string, text: string) => fs.writeFileSync(path.join(e.conf, rel), text);
const noLint = async (): Promise<LintResultDto> => ({ tools: [{ name: "eslint", available: true, ran: true }], problems: [] });

async function closedPort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const p = (srv.address() as AddressInfo).port;
  await new Promise<void>((r) => srv.close(() => r()));
  return p;
}

describe("git status", () => {
  it("status lists changed files under roots only", async () => {
    const e = await setup();
    write(e, TEMP_CSS, ".x { fill: red; }\n");
    write(e, NEW_CSS, ".n {}\n");
    write(e, DALI, '{ "title": "Dali 2", "views": [] }\n');
    e.sh(["add", "--", DALI]);
    write(e, "README.md", "changed\n");
    const s = await status(e);
    expect(s).toMatchObject({ isRepo: true, branch: "main", defaultBranch: "main", onDefault: true, upstream: "origin/main", ahead: 0, behind: 0, otherChanges: 1, remote: { name: "origin" } });
    expect(s.detached).toBeFalsy();
    expect(s.ticket).toBeUndefined();
    expect([...s.changed].sort((a, b) => a.file.localeCompare(b.file))).toEqual([
      { file: DALI, status: "modified", staged: true },
      { file: NEW_CSS, status: "untracked", staged: false },
      { file: TEMP_CSS, status: "modified", staged: false },
    ]);
  });

  it("checkout below the repository's top: paths relative to the checkout", async () => {
    const fx = writeFixture();
    const sh = (args: string[]) => execFileSync("git", args, { cwd: fx.tmp, encoding: "utf8" });
    sh(["init", "-q", "-b", "main"]);
    sh(["add", "-A"]);
    sh(["commit", "-q", "-m", "initial"]);
    let port = 0;
    const { app } = await createApp({ conf: fx.conf, token, port: () => port, watch: false, log: () => {} });
    await app.listen({ host: "127.0.0.1", port: 0 });
    port = (app.server.address() as AddressInfo).port;
    envs.push({ fx, app } as Env);
    fs.writeFileSync(path.join(fx.conf, TEMP_CSS), ".x {}\n");
    fs.writeFileSync(path.join(fx.tmp, "outside.txt"), "x\n");
    const r = await fetch(`http://127.0.0.1:${port}/api/git/status`, { headers: { authorization: `Bearer ${token}` } });
    const s = (await r.json()) as GitStatusDto;
    expect(s).toMatchObject({ isRepo: true, branch: "main", changed: [{ file: TEMP_CSS, status: "modified", staged: false }], otherChanges: 1 });
    expect(s.remote).toBeUndefined();
  });

  it("not a repo → isRepo false", async () => {
    const e = await setup({ repo: false });
    const s = await status(e);
    expect(s).toMatchObject({ isRepo: false, onDefault: false, changed: [], otherChanges: 0 });
    expect((await e.call("POST", "/api/git/start", { ticket: "ABC-1" })).status).toBe(409);
  });

  it("default branch from origin/HEAD, else main; ahead/behind", async () => {
    const e = await setup();
    e.sh(["remote", "set-head", "origin", "-d"]);
    expect((await status(e)).defaultBranch).toBe("main");
    e.sh(["switch", "-q", "-c", "trunk"]);
    e.sh(["push", "-q", "origin", "trunk"]);
    e.sh(["remote", "set-head", "origin", "trunk"]);
    write(e, TEMP_CSS, ".x {}\n");
    e.sh(["commit", "-q", "-am", "local"]);
    const s = await status(e);
    // No upstream: ahead/behind are counted against origin's default branch.
    expect(s).toMatchObject({ branch: "trunk", defaultBranch: "trunk", onDefault: true, ahead: 1, behind: 0 });
    expect(s.upstream).toBeUndefined();
  });
});

describe("git diff", () => {
  it("diff old/new", async () => {
    const e = await setup();
    write(e, TEMP_CSS, ".x { fill: red; }\n");
    let r = await e.call("GET", `/api/git/diff?file=${encodeURIComponent(TEMP_CSS)}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ file: TEMP_CSS, old: CSS, new: ".x { fill: red; }\n" });
    write(e, NEW_CSS, ".n {}\n");
    r = await e.call("GET", `/api/git/diff?file=${encodeURIComponent(NEW_CSS)}`);
    expect(r.body).toEqual({ file: NEW_CSS, new: ".n {}\n" });
    fs.rmSync(path.join(e.conf, SHARED_CSS));
    r = await e.call("GET", `/api/git/diff?file=${encodeURIComponent(SHARED_CSS)}`);
    expect(r.body).toEqual({ file: SHARED_CSS, old: ".b { fill: blue; }\n" });
    fs.writeFileSync(path.join(e.conf, "wms/resources/img.png"), new Uint8Array([0x89, 0x50, 0, 1, 2]));
    r = await e.call("GET", `/api/git/diff?file=${encodeURIComponent("wms/resources/img.png")}`);
    expect(r.body).toEqual({ file: "wms/resources/img.png", binary: true });
  });
});

describe("start a change", () => {
  it("start change creates feature branch from origin default", async () => {
    const e = await setup();
    const remoteHead = pushFromElsewhere(e, "wms/resources/other.css", ".o {}\n");
    const localMain = e.sh(["rev-parse", "main"]).trim();
    const r = await e.call("POST", "/api/git/start", { ticket: "ABC-123" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ isRepo: true, branch: "feature/ABC-123", ticket: "ABC-123", onDefault: false, defaultBranch: "main" });
    expect(r.body.upstream).toBeUndefined();
    expect(e.sh(["rev-parse", "HEAD"]).trim()).toBe(remoteHead);
    expect(e.sh(["rev-parse", "main"]).trim()).toBe(localMain);
    expect(e.read("wms/resources/other.css")).toBe(".o {}\n");
  });

  it("start change keeps local edits", async () => {
    const e = await setup();
    pushFromElsewhere(e, SHARED_CSS, ".b { fill: green; }\n");
    write(e, TEMP_CSS, ".mine {}\n");
    write(e, NEW_CSS, ".new {}\n");
    expect((await e.call("POST", "/api/git/start", { ticket: "ABC-1" })).status).toBe(200);
    expect(e.read(TEMP_CSS)).toBe(".mine {}\n");
    expect(e.read(NEW_CSS)).toBe(".new {}\n");

    // A local edit of a file the remote changed: git refuses, nothing is lost.
    const e2 = await setup();
    pushFromElsewhere(e2, SHARED_CSS, ".b { fill: green; }\n");
    write(e2, SHARED_CSS, ".b { fill: mine; }\n");
    const r = await e2.call("POST", "/api/git/start", { ticket: "ABC-2" });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("git");
    expect(r.body.message).toMatch(/overwritten/);
    expect(r.body.message).toContain(SHARED_CSS);
    expect(e2.read(SHARED_CSS)).toBe(".b { fill: mine; }\n");
    expect((await status(e2)).branch).toBe("main");
  });

  it("start with existing branch switches", async () => {
    const e = await setup();
    e.sh(["switch", "-q", "-c", "feature/ABC-7"]);
    write(e, TEMP_CSS, ".f {}\n");
    e.sh(["commit", "-q", "-am", "feature work"]);
    const head = e.sh(["rev-parse", "HEAD"]).trim();
    e.sh(["switch", "-q", "main"]);
    pushFromElsewhere(e, "wms/resources/other.css", ".o {}\n");
    const r = await e.call("POST", "/api/git/start", { ticket: "ABC-7" });
    expect(r.status).toBe(200);
    expect(r.body.branch).toBe("feature/ABC-7");
    expect(e.sh(["rev-parse", "HEAD"]).trim()).toBe(head);
  });

  it("invalid ticket 400", async () => {
    const e = await setup();
    for (const ticket of ["abc-1", "A-1", "ABC-12345678", "ABC-1; rm -rf", "--force", "ABC-1\n", "ABCDEFGHIJKLMNOPQ-1", 5, undefined])
      expect((await e.call("POST", "/api/git/start", { ticket })).status, String(ticket)).toBe(400);
    expect((await e.call("POST", "/api/git/start", { ticket: "ABC-1", extra: 1 })).status).toBe(400);
    expect((await status(e)).branch).toBe("main");
  });
});

describe("commit", () => {
  it("commit only chosen files", async () => {
    const e = await setup({ app: { lint: noLint } });
    write(e, TEMP_CSS, ".x {}\n");
    write(e, SHARED_CSS, ".y {}\n");
    write(e, DALI, '{ "title": "D2", "views": [] }\n');
    e.sh(["add", "--", DALI]);
    write(e, NEW_CSS, ".n {}\n");
    const r = await e.call("POST", "/api/git/commit", { files: [TEMP_CSS, NEW_CSS], message: "[ABC-1] Change temp" });
    expect(r.status).toBe(200);
    expect(r.body.commit).toBe(e.sh(["rev-parse", "HEAD"]).trim());
    expect(e.sh(["show", "--name-only", "--format=%s", "HEAD"]).trim().split("\n")).toEqual(["[ABC-1] Change temp", "", NEW_CSS, TEMP_CSS]);
    const s = await status(e);
    expect([...s.changed].sort((a, b) => a.file.localeCompare(b.file))).toEqual([
      { file: DALI, status: "modified", staged: true },
      { file: SHARED_CSS, status: "modified", staged: false },
    ]);
  });

  it("commit message validation", async () => {
    const e = await setup({ app: { lint: noLint } });
    write(e, TEMP_CSS, ".x {}\n");
    const head = e.sh(["rev-parse", "HEAD"]).trim();
    for (const message of ["", "   \n", "x".repeat(5001), "a\0b", 7, undefined])
      expect((await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message })).status).toBe(400);
    for (const files of [[], "x", [TEMP_CSS, TEMP_CSS], [5], undefined])
      expect((await e.call("POST", "/api/git/commit", { files, message: "m" })).status).toBe(400);
    expect(e.sh(["rev-parse", "HEAD"]).trim()).toBe(head);
    // A message that looks like an option is a message.
    const r = await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "--amend" });
    expect(r.status).toBe(200);
    expect(e.sh(["log", "-1", "--format=%s"]).trim()).toBe("--amend");
    expect(e.sh(["rev-parse", "HEAD~1"]).trim()).toBe(head);
  });

  it("commit is gated by the linters", async () => {
    // Default (the real linters, none installed in the fixture): blocked unless overridden.
    const e = await setup();
    write(e, TEMP_CSS, ".x {}\n");
    const head = e.sh(["rev-parse", "HEAD"]).trim();
    let r = await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "m" });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("lint");
    expect(r.body.lint.tools.some((t: LintResultDto["tools"][number]) => !t.ran && t.reason !== undefined)).toBe(true);
    expect(e.sh(["rev-parse", "HEAD"]).trim()).toBe(head);
    r = await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "m", overrideLint: true });
    expect(r.status).toBe(200);
    expect(e.sh(["log", "-1", "--format=%B"]).trim()).toBe("m");

    // A lint error blocks; a warning does not; the hook gets the files.
    const seen: string[][] = [];
    let problems: LintResultDto["problems"] = [{ file: TEMP_CSS, line: 1, severity: "error", message: "bad", tool: "stylelint" }];
    const e2 = await setup({
      app: { lint: async (files) => (seen.push(files), { tools: [{ name: "stylelint", available: true, ran: true }], problems }) },
    });
    write(e2, TEMP_CSS, ".x {}\n");
    r = await e2.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "m" });
    expect(r.status).toBe(422);
    expect(r.body.lint.problems).toEqual(problems);
    problems = [{ ...problems[0], severity: "warning" }];
    expect((await e2.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "m" })).status).toBe(200);
    expect(seen).toEqual([[TEMP_CSS], [TEMP_CSS]]);
  });

  it("a crashing lint hook blocks", async () => {
    const e = await setup({ app: { lint: async () => { throw new Error("boom"); } } });
    write(e, TEMP_CSS, ".x {}\n");
    const r = await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "m" });
    expect(r.status).toBe(422);
    expect(lintBlocks(r.body.lint)).toBe(true);
    expect(e.sh(["log", "--format=%s"]).trim()).toBe("initial");
  });

  it("lintBlocks: errors and tools that could not run block, warnings do not", () => {
    const ok: LintResultDto = { tools: [{ name: "eslint", available: true, ran: true }, { name: "vnu", available: false, ran: false }], problems: [] };
    expect(lintBlocks(ok)).toBe(false);
    expect(lintBlocks({ ...ok, problems: [{ file: "a", severity: "warning", message: "w", tool: "eslint" }] })).toBe(false);
    expect(lintBlocks({ ...ok, problems: [{ file: "a", severity: "error", message: "e", tool: "eslint" }] })).toBe(true);
    expect(lintBlocks({ ...ok, tools: [{ name: "xmllint", available: false, ran: false, reason: "xmllint not found" }] })).toBe(true);
  });
});

describe("push", () => {
  async function onFeature(e: Env, ticket = "ABC-1") {
    expect((await e.call("POST", "/api/git/start", { ticket })).status).toBe(200);
    write(e, TEMP_CSS, ".x {}\n");
    expect((await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: `[${ticket}] x`, overrideLint: true })).status).toBe(200);
  }

  it("push feature branch", async () => {
    const e = await setup();
    await onFeature(e);
    expect((await status(e)).ahead).toBe(1);
    const r = await e.call("POST", "/api/git/push", {});
    expect(r.status).toBe(200);
    expect(r.body.pushed).toBe(true);
    expect(r.body.prUrl).toBeUndefined(); // a local bare origin has no web URL
    expect(e.sh(["rev-parse", "refs/heads/feature/ABC-1"], e.origin).trim()).toBe(e.sh(["rev-parse", "HEAD"]).trim());
    expect(await status(e)).toMatchObject({ upstream: "origin/feature/ABC-1", ahead: 0, behind: 0 });
  });

  it("refuses push of main", async () => {
    const e = await setup();
    write(e, TEMP_CSS, ".x {}\n");
    e.sh(["commit", "-q", "-am", "on main"]);
    const before = e.sh(["rev-parse", "refs/heads/main"], e.origin).trim();
    let r = await e.call("POST", "/api/git/push", {});
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("not-feature-branch");
    e.sh(["switch", "-q", "-c", "feature/lowercase"]);
    r = await e.call("POST", "/api/git/push", {});
    expect(r.status).toBe(409);
    e.sh(["switch", "-q", "--detach"]);
    expect((await e.call("POST", "/api/git/push", {})).status).toBe(409);
    expect(e.sh(["rev-parse", "refs/heads/main"], e.origin).trim()).toBe(before);
    expect(e.sh(["branch", "--list", "--format=%(refname)"], e.origin).trim()).toBe("refs/heads/main");
  });

  it("refuses non-fast-forward push", async () => {
    const e = await setup();
    await onFeature(e);
    expect((await e.call("POST", "/api/git/push", {})).status).toBe(200);
    const theirs = pushFromElsewhere(e, "wms/resources/theirs.css", ".t {}\n", "feature/ABC-1");
    write(e, SHARED_CSS, ".mine {}\n");
    expect((await e.call("POST", "/api/git/commit", { files: [SHARED_CSS], message: "mine", overrideLint: true })).status).toBe(200);
    const r = await e.call("POST", "/api/git/push", {});
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/rejected/);
    expect(e.sh(["rev-parse", "refs/heads/feature/ABC-1"], e.origin).trim()).toBe(theirs);
  });

  it("push without credentials fails fast", async () => {
    const e = await setup();
    e.sh(["switch", "-q", "-c", "feature/ABC-2"]);
    e.sh(["remote", "set-url", "origin", `http://127.0.0.1:${await closedPort()}/x.git`]);
    const t0 = Date.now();
    const r = await e.call("POST", "/api/git/push", {});
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(r.status).toBe(409);
    expect(r.body.message.length).toBeGreaterThan(0);
  }, 30_000);

  it("prUrl from https and ssh remotes", async () => {
    for (const [url, web] of [
      ["https://github.com/fmidev/wms-conf.git", "https://github.com/fmidev/wms-conf"],
      ["https://user:secret@github.com/fmidev/wms-conf", "https://github.com/fmidev/wms-conf"],
      ["git@github.com:fmidev/wms-conf.git", "https://github.com/fmidev/wms-conf"],
      ["ssh://git@github.com:22/fmidev/wms-conf.git", "https://github.com/fmidev/wms-conf"],
      ["ssh://git@gitlab.example.org/group/sub/conf.git/", "https://gitlab.example.org/group/sub/conf"],
    ])
      expect(webUrlOf(url), url).toBe(web);
    for (const url of ["/tmp/origin.git", "file:///tmp/o.git", "http://127.0.0.1:1/x.git", "ext::sh -c x", "-oProxyCommand=x:y/z"]) expect(webUrlOf(url), url).toBeUndefined();
    expect(prUrlOf("https://github.com/fmidev/wms-conf", "main", "feature/ABC-1")).toBe("https://github.com/fmidev/wms-conf/compare/main...feature/ABC-1?expand=1");
    expect(prUrlOf("https://gitlab.example.org/g/c", "main", "feature/ABC-1")).toBeUndefined();

    // The push answers the browser's PR URL (fetch URL on GitHub, pushes to the bare repository).
    const e = await setup();
    e.sh(["remote", "set-url", "origin", "git@github.com:fmidev/wms-conf.git"]);
    e.sh(["remote", "set-url", "--push", "origin", e.origin]);
    expect((await status(e)).remote).toEqual({ name: "origin", webUrl: "https://github.com/fmidev/wms-conf" });
    e.sh(["switch", "-q", "-c", "feature/ABC-3"]);
    write(e, TEMP_CSS, ".x {}\n");
    e.sh(["commit", "-q", "-am", "x"]);
    const r = await e.call("POST", "/api/git/push", {});
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ pushed: true, prUrl: "https://github.com/fmidev/wms-conf/compare/main...feature/ABC-3?expand=1" });
  });

  it("pr without gh answers the browser URL", async () => {
    const e = await setup({ app: { gh: "/nonexistent/gh" } });
    e.sh(["remote", "set-url", "origin", "https://github.com/fmidev/wms-conf.git"]);
    e.sh(["remote", "set-url", "--push", "origin", e.origin]);
    e.sh(["switch", "-q", "-c", "feature/ABC-4"]);
    const r = await e.call("POST", "/api/git/pr", { title: "T", body: "B" });
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: "gh-unavailable", prUrl: "https://github.com/fmidev/wms-conf/compare/main...feature/ABC-4?expand=1" });
    expect((await e.call("POST", "/api/git/pr", { title: "", body: "B" })).status).toBe(400);
  });
});

describe("emergency push to the default branch", () => {
  it("needs the default branch's name as confirmation", async () => {
    const e = await setup();
    expect((await e.call("POST", "/api/git/start", { ticket: "ABC-7" })).status).toBe(200);
    write(e, TEMP_CSS, ".x {}\n");
    expect((await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "[ABC-7] x", overrideLint: true })).status).toBe(200);
    const before = e.sh(["rev-parse", "refs/heads/main"], e.origin).trim();
    for (const body of [{}, { confirm: true }, { confirm: "main", force: true }]) expect((await e.call("POST", "/api/git/push-default", body)).status).toBe(400);
    const r = await e.call("POST", "/api/git/push-default", { confirm: "master" });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/"main"/);
    expect(e.sh(["rev-parse", "refs/heads/main"], e.origin).trim()).toBe(before);
  });

  it("pushes the feature branch onto main and logs it", async () => {
    const logged: unknown[] = [];
    const e = await setup({ app: { log: (x) => logged.push(x) } });
    expect((await e.call("POST", "/api/git/start", { ticket: "ABC-8" })).status).toBe(200);
    write(e, TEMP_CSS, ".x {}\n");
    expect((await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "[ABC-8] x", overrideLint: true })).status).toBe(200);
    const r = await e.call("POST", "/api/git/push-default", { confirm: "main" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ pushed: true, branch: "main" });
    expect(e.sh(["rev-parse", "refs/heads/main"], e.origin).trim()).toBe(e.sh(["rev-parse", "HEAD"]).trim());
    expect(logged.some((x) => typeof x === "string" && /emergency push.*feature\/ABC-8.*origin\/main/.test(x))).toBe(true);
  });

  it("without required pull requests (.slayer.json) it is not logged as an emergency", async () => {
    const logged: unknown[] = [];
    const e = await setup({ app: { log: (x) => logged.push(x) } });
    expect((await status(e)).requirePullRequest).toBe(true);
    write(e, ".slayer.json", '{ "git": { "requirePullRequest": false } }\n');
    expect((await status(e)).requirePullRequest).toBe(false);
    expect((await e.call("POST", "/api/git/start", { ticket: "ABC-6" })).status).toBe(200);
    write(e, TEMP_CSS, ".x {}\n");
    expect((await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "[ABC-6] x", overrideLint: true })).status).toBe(200);
    expect((await e.call("POST", "/api/git/push-default", { confirm: "master" })).status).toBe(400);
    expect((await e.call("POST", "/api/git/push-default", { confirm: "main" })).status).toBe(200);
    expect(e.sh(["rev-parse", "refs/heads/main"], e.origin).trim()).toBe(e.sh(["rev-parse", "HEAD"]).trim());
    expect(logged.some((x) => typeof x === "string" && /emergency/.test(x))).toBe(false);
  });

  it("is never forced and refuses outside a feature branch", async () => {
    const e = await setup();
    expect((await e.call("POST", "/api/git/start", { ticket: "ABC-9" })).status).toBe(200);
    const theirs = pushFromElsewhere(e, "wms/resources/theirs.css", ".t {}\n");
    write(e, TEMP_CSS, ".x {}\n");
    expect((await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "[ABC-9] x", overrideLint: true })).status).toBe(200);
    const r = await e.call("POST", "/api/git/push-default", { confirm: "main" });
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/rejected/);
    expect(e.sh(["rev-parse", "refs/heads/main"], e.origin).trim()).toBe(theirs);
    e.sh(["switch", "-q", "main"]);
    const main = await e.call("POST", "/api/git/push-default", { confirm: "main" });
    expect(main.status).toBe(409);
    expect(main.body.error).toBe("not-feature-branch");
  });
});

describe("discard", () => {
  it("discard needs confirm", async () => {
    const e = await setup();
    write(e, TEMP_CSS, ".x {}\n");
    for (const body of [{ file: TEMP_CSS }, { file: TEMP_CSS, confirm: "yes" }, { file: TEMP_CSS, confirm: true }])
      expect((await e.call("POST", "/api/git/discard", body)).status).toBe(400);
    expect(e.read(TEMP_CSS)).toBe(".x {}\n");
  });

  it("discard restores tracked file", async () => {
    const e = await setup();
    write(e, TEMP_CSS, ".x {}\n");
    e.sh(["add", "--", TEMP_CSS]);
    write(e, TEMP_CSS, ".y {}\n");
    const r = await e.call("POST", "/api/git/discard", { file: TEMP_CSS, confirm: "discard" });
    expect(r.status).toBe(200);
    expect(e.read(TEMP_CSS)).toBe(CSS);
    expect(r.body.changed).toEqual([]);
  });

  it("discard removes an untracked file through the writer (undoable)", async () => {
    const e = await setup();
    write(e, NEW_CSS, ".n {}\n");
    let r = await e.call("POST", "/api/git/discard", { file: NEW_CSS, confirm: "discard" });
    expect(r.status).toBe(200);
    expect(fs.existsSync(path.join(e.conf, NEW_CSS))).toBe(false);
    r = await e.call("POST", "/api/undo", {});
    expect(r.status).toBe(200);
    expect(e.read(NEW_CSS)).toBe(".n {}\n");
    // An added (staged, not in HEAD) file is unstaged and removed the same way.
    e.sh(["add", "--", NEW_CSS]);
    r = await e.call("POST", "/api/git/discard", { file: NEW_CSS, confirm: "discard" });
    expect(r.status).toBe(200);
    expect(fs.existsSync(path.join(e.conf, NEW_CSS))).toBe(false);
    expect(e.sh(["status", "--porcelain"]).trim()).toBe("");
    expect((await e.call("POST", "/api/undo", {})).status).toBe(200);
    expect(e.read(NEW_CSS)).toBe(".n {}\n");
    // Not a file the writer handles: refused, kept.
    write(e, "wms/resources/x.svg", "<svg/>");
    r = await e.call("POST", "/api/git/discard", { file: "wms/resources/x.svg", confirm: "discard" });
    expect(r.status).toBe(422);
    expect(e.read("wms/resources/x.svg")).toBe("<svg/>");
  });
});

describe("confinement and messages", () => {
  it("paths outside roots refused", async () => {
    const e = await setup({ app: { lint: noLint } });
    write(e, "README.md", "changed\n");
    for (const file of ["README.md", "../README.md", "wms/../README.md", "/etc/passwd", ".git/config"]) {
      expect((await e.call("GET", `/api/git/diff?file=${encodeURIComponent(file)}`)).status, file).toBe(400);
      expect((await e.call("POST", "/api/git/discard", { file, confirm: "discard" })).status, file).toBe(400);
      expect((await e.call("POST", "/api/git/commit", { files: [file], message: "m" })).status, file).toBe(400);
    }
    expect(e.read("README.md")).toBe("changed\n");
    expect(e.sh(["log", "--format=%s"]).trim()).toBe("initial");
  });

  it("pathspec characters are literal", async () => {
    const e = await setup({ app: { lint: noLint } });
    write(e, TEMP_CSS, ".x {}\n");
    write(e, SHARED_CSS, ".y {}\n");
    // "wms/resources/*.css" names no file: nothing is committed (not every CSS file there).
    const r = await e.call("POST", "/api/git/commit", { files: ["wms/resources/*.css"], message: "m" });
    expect(r.status).toBe(409);
    expect(e.sh(["log", "--format=%s"]).trim()).toBe("initial");
  });

  it("git errors redacted", async () => {
    const e = await setup();
    e.sh(["switch", "-q", "-c", "feature/ABC-5"]);
    e.sh(["remote", "set-url", "origin", path.join(e.conf, "missing.git")]);
    const r = await e.call("POST", "/api/git/push", {});
    expect(r.status).toBe(409);
    expect(r.text).not.toContain(e.conf);
    expect(r.text).not.toContain(e.fx.tmp);
    expect(r.body.message).toContain("<checkout>");
  });

  it("git status goes out as an event after writes and git operations", async () => {
    const e = await setup();
    const got: GitStatusDto[] = [];
    e.git.onChange((s) => got.push(s));
    const file = (await e.call("GET", `/api/file?file=${encodeURIComponent(TEMP_CSS)}`)).body;
    const r = await e.call("POST", "/api/edit", { edits: [{ file: TEMP_CSS, baseHash: file.hash, css: [{ op: "setDecl", className: "cold", prop: "fill", value: "#000000" }] }] });
    expect(r.status).toBe(200);
    for (let i = 0; i < 100 && !got.some((s) => s.changed.length > 0); i++) await new Promise((res) => setTimeout(res, 20));
    expect(got.at(-1)?.changed).toEqual([{ file: TEMP_CSS, status: "modified", staged: false }]);
    expect((await e.call("POST", "/api/git/start", { ticket: "ABC-9" })).status).toBe(200);
    expect(got.at(-1)?.branch).toBe("feature/ABC-9");
  });
});

/** An HTTP server answering every request 401 (Basic) after `delayMs`. */
async function needsAuthServer(delayMs = 0): Promise<{ url: string; close(): Promise<void> }> {
  const srv = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(401, { "www-authenticate": 'Basic realm="test"', "content-type": "text/plain" });
      res.end("auth needed");
    }, delayMs);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/x.git`,
    close: () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); }),
  };
}

describe("credentials and the network", () => {
  it("no askpass program is run; a clear message instead", async () => {
    const e = await setup();
    const log = path.join(e.fx.tmp, "askpass.log");
    const script = path.join(e.fx.tmp, "askpass.sh");
    fs.writeFileSync(script, `#!/bin/sh\necho "$@" >> '${log}'\necho secret\n`, { mode: 0o755 });
    process.env.SSH_ASKPASS = script;
    process.env.GIT_ASKPASS = script;
    process.env.SSH_ASKPASS_REQUIRE = "force";
    process.env.DISPLAY = ":0";
    const srv = await needsAuthServer();
    try {
      e.sh(["remote", "set-url", "origin", srv.url]);
      e.sh(["switch", "-q", "-c", "feature/ABC-6"]);
      const t0 = Date.now();
      const push = await e.call("POST", "/api/git/push", {});
      const start = await e.call("POST", "/api/git/start", { ticket: "ABC-6" });
      expect(Date.now() - t0).toBeLessThan(20_000);
      for (const r of [push, start]) {
        expect(r.status).toBe(409);
        expect(r.body.message).toMatch(/^Credentials are needed for origin.*credential helper/);
      }
      expect(fs.existsSync(log)).toBe(false);
    } finally {
      for (const k of ["SSH_ASKPASS", "GIT_ASKPASS", "SSH_ASKPASS_REQUIRE", "DISPLAY"]) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
      }
      await srv.close();
    }
  }, 30_000);

  it("a slow push does not hold saves", async () => {
    const e = await setup();
    const srv = await needsAuthServer(2000);
    try {
      e.sh(["remote", "set-url", "origin", srv.url]);
      e.sh(["switch", "-q", "-c", "feature/ABC-8"]);
      const push = e.call("POST", "/api/git/push", {});
      await new Promise((r) => setTimeout(r, 300));
      const file = (await e.call("GET", `/api/file?file=${encodeURIComponent(TEMP_CSS)}`)).body;
      const t0 = Date.now();
      const r = await e.call("POST", "/api/edit", { edits: [{ file: TEMP_CSS, baseHash: file.hash, css: [{ op: "setDecl", className: "cold", prop: "fill", value: "#000000" }] }] });
      expect(r.status).toBe(200);
      expect(Date.now() - t0).toBeLessThan(1000);
      expect((await push).status).toBe(409);
    } finally {
      await srv.close();
    }
  }, 30_000);

  it("credentials in a remote URL are stripped from messages", async () => {
    const e = await setup();
    e.sh(["switch", "-q", "-c", "feature/ABC-2"]);
    e.sh(["remote", "set-url", "origin", `http://user:s3cr3tTok@127.0.0.1:${await closedPort()}/x.git`]);
    const r = await e.call("POST", "/api/git/push", {});
    expect(r.status).toBe(409);
    expect(r.text).not.toContain("s3cr3tTok");
  });
});

describe("commit and discard edge cases", () => {
  it("files changed since lint: 409", async () => {
    const e = await setup({ app: { lint: async () => (write(e, TEMP_CSS, ".changed {}\n"), { tools: [], problems: [] }) } });
    write(e, TEMP_CSS, ".x {}\n");
    const r = await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "m" });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: "changed-since-lint", files: [TEMP_CSS] });
    expect(e.sh(["log", "--format=%s"]).trim()).toBe("initial");
  });

  it("a refused commit restores the staging of the files", async () => {
    const e = await setup();
    const hook = path.join(e.conf, ".git/hooks/pre-commit");
    fs.writeFileSync(hook, "#!/bin/sh\necho 'hook says no' >&2\nexit 1\n", { mode: 0o755 });
    write(e, TEMP_CSS, ".x {}\n");
    write(e, NEW_CSS, ".n {}\n");
    write(e, SHARED_CSS, ".s {}\n");
    e.sh(["add", "--", SHARED_CSS]);
    const r = await e.call("POST", "/api/git/commit", { files: [TEMP_CSS, NEW_CSS, SHARED_CSS], message: "m", overrideLint: true });
    expect(r.status).toBe(409);
    expect(r.body.message).toContain("hook says no");
    expect(r.body.message).toMatch(/unstaged again/);
    const s = await status(e);
    expect([...s.changed].sort((a, b) => a.file.localeCompare(b.file))).toEqual([
      { file: NEW_CSS, status: "untracked", staged: false },
      { file: TEMP_CSS, status: "modified", staged: false },
      { file: SHARED_CSS, status: "modified", staged: true },
    ]);
  });

  it("discard of an intent-to-add file goes through the writer; redo removes again", async () => {
    const e = await setup();
    write(e, NEW_CSS, ".n {}\n");
    e.sh(["add", "-N", "--", NEW_CSS]);
    let r = await e.call("POST", "/api/git/discard", { file: NEW_CSS, confirm: "discard" });
    expect(r.status).toBe(200);
    expect(fs.existsSync(path.join(e.conf, NEW_CSS))).toBe(false);
    expect(e.sh(["status", "--porcelain"]).trim()).toBe("");
    expect((await e.call("POST", "/api/undo", {})).status).toBe(200);
    expect(e.read(NEW_CSS)).toBe(".n {}\n");
    r = await e.call("POST", "/api/redo", {});
    expect(r.status).toBe(200);
    expect(r.body.files).toEqual([{ file: NEW_CSS, hash: "" }]);
    expect(fs.existsSync(path.join(e.conf, NEW_CSS))).toBe(false);
  });

  it("discard of an added file deleted from the working tree (AD) unstages it", async () => {
    const e = await setup();
    write(e, NEW_CSS, ".n {}\n");
    e.sh(["add", "--", NEW_CSS]);
    fs.rmSync(path.join(e.conf, NEW_CSS));
    const r = await e.call("POST", "/api/git/discard", { file: NEW_CSS, confirm: "discard" });
    expect(r.status).toBe(200);
    expect(e.sh(["status", "--porcelain"]).trim()).toBe("");
  });

  it("a refused removal leaves the index unchanged", async () => {
    const e = await setup();
    write(e, "wms/resources/x.svg", "<svg/>");
    e.sh(["add", "--", "wms/resources/x.svg"]);
    const r = await e.call("POST", "/api/git/discard", { file: "wms/resources/x.svg", confirm: "discard" });
    expect(r.status).toBe(422);
    expect(e.sh(["status", "--porcelain"]).trim()).toBe("A  wms/resources/x.svg");
  });
});

describe("final review fixes", () => {
  it("discarding a staged rename restores the original path too", async () => {
    const e = await setup();
    const moved = "wms/customers/fmi/layers/moved.css";
    e.sh(["mv", "--", TEMP_CSS, moved]);
    expect(e.sh(["status", "--porcelain"]).trim()).toBe(`R  ${TEMP_CSS} -> ${moved}`);
    const r = await e.call("POST", "/api/git/discard", { file: moved, confirm: "discard" });
    expect(r.status).toBe(200);
    expect(fs.existsSync(path.join(e.conf, moved))).toBe(false);
    expect(e.read(TEMP_CSS)).toBe(CSS);
    expect(e.sh(["status", "--porcelain"]).trim()).toBe("");
    expect((r.body as GitStatusDto).changed).toEqual([]);
  });

  it("a staged rename whose original path was made again: the file there is kept, the deletion unstaged", async () => {
    const e = await setup();
    const moved = "wms/customers/fmi/layers/moved.css";
    e.sh(["mv", "--", TEMP_CSS, moved]);
    write(e, TEMP_CSS, ".again {}\n");
    const r = await e.call("POST", "/api/git/discard", { file: moved, confirm: "discard" });
    expect(r.status).toBe(200);
    expect(e.read(TEMP_CSS)).toBe(".again {}\n");
    expect(e.sh(["status", "--porcelain"]).trimEnd()).toBe(` M ${TEMP_CSS}`);
  });

  const edit = async (e: Env) => {
    const file = (await e.call("GET", `/api/file?file=${encodeURIComponent(TEMP_CSS)}`)).body;
    const r = await e.call("POST", "/api/edit", { edits: [{ file: TEMP_CSS, baseHash: file.hash, css: [{ op: "setDecl", className: "cold", prop: "fill", value: "#000000" }] }] });
    expect(r.status).toBe(200);
  };

  it("the undo history is cleared when Start a change switches the branch", async () => {
    const e = await setup();
    const events: EventDto[] = [];
    e.state.subscribe((x) => events.push(x));
    await edit(e);
    expect((await e.call("GET", "/api/history")).body.undo).toHaveLength(1);
    expect((await e.call("POST", "/api/git/start", { ticket: "ABC-9" })).status).toBe(200);
    expect((await e.call("GET", "/api/history")).body).toEqual({ undo: [], redo: [] });
    expect(events).toContainEqual({ type: "history", reason: "The branch changed from main to feature/ABC-9: the undo history was cleared." });
    expect((await e.call("POST", "/api/undo", {})).status).toBe(409);
  });

  it("the undo history is cleared when the branch changes outside (seen by status)", async () => {
    const e = await setup();
    const events: EventDto[] = [];
    e.state.subscribe((x) => events.push(x));
    expect((await status(e)).branch).toBe("main");
    await edit(e);
    e.sh(["switch", "-q", "-c", "other"]);
    expect((await status(e)).branch).toBe("other");
    expect((await e.call("GET", "/api/history")).body).toEqual({ undo: [], redo: [] });
    expect(events.some((x) => x.type === "history")).toBe(true);
  });

  it("the history survives a commit on the same branch", async () => {
    const e = await setup({ app: { lint: noLint } });
    expect((await e.call("POST", "/api/git/start", { ticket: "ABC-9" })).status).toBe(200);
    await edit(e);
    const c = await e.call("POST", "/api/git/commit", { files: [TEMP_CSS], message: "x" });
    expect(c.status).toBe(200);
    expect((await e.call("GET", "/api/history")).body.undo).toHaveLength(1);
  });

  it("the commit route accepts as many files as a refactoring batch", async () => {
    const e = await setup({ app: { lint: noLint } });
    const many = Array.from({ length: 1500 }, (_, i) => `wms/customers/fmi/layers/x${i}.css`);
    const r = await e.call("POST", "/api/git/commit", { files: many, message: "x" });
    expect(r.body?.error).not.toBe("Bad files");
    const tooMany = Array.from({ length: 2001 }, (_, i) => `wms/customers/fmi/layers/x${i}.css`);
    expect((await e.call("POST", "/api/git/commit", { files: tooMany, message: "x" })).body.error).toBe("Bad files");
  });
});
