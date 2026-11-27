import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.join(import.meta.dirname, "../src");
/** Calls of node:fs functions that change files (or open them, possibly for writing). */
const WRITES = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|mkdtemp|copyFile|truncate|ftruncate|createWriteStream|symlink|chmod|fchmod|lchmod|chown|utimes|futimes|lutimes|write|writev|cp|link|open|openAsBlob)(Sync)?\s*\(/;
/** The one module that writes the checkout (spec §7.3): edits, copies, undo/redo. */
const WRITER = "write.ts";
/** Writes only its own temporary directory (the managed smartmetd's configuration; smartmetd.test checks the checkout stays untouched). */
const TEMP_WRITER = "smartmetd.ts";
/** Starts every child process (git, gh, the linters): no shell, group kill, timeout. */
const RUNNER = "run.ts";
/** Writes and removes only its own probe (slayer-probe-<random>.json) in a WMS products directory: the external server's root check. */
const ROOT_CHECK = "rootcheck.ts";
/** Runs the checkout's linters; writes only SVG wrapper copies below a new directory in the system temp directory. */
const LINT = "lint.ts";
/** Runs git (which changes the working tree on a switch or restore) but writes no file itself: it removes untracked files through the writer. */
const GIT = "git.ts";
/** Writes only its cache directory (press product thumbnails, outside the checkout). */
const CACHE_WRITER = "thumbnails.ts";

describe("read-only", () => {
  it("server source writes only in write.ts (and smartmetd.ts, its temp directory)", () => {
    const files = fs.readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
    expect(files).toContain(WRITER);
    const offenders = files.filter((f) => f !== WRITER && f !== TEMP_WRITER && f !== LINT && f !== ROOT_CHECK && f !== CACHE_WRITER && WRITES.test(fs.readFileSync(path.join(SRC, f), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("thumbnails.ts writes only in its cache directory", () => {
    const src = fs.readFileSync(path.join(SRC, CACHE_WRITER), "utf8");
    const calls = [...src.matchAll(new RegExp(`${WRITES.source}([^,)]*)`, "g"))].map((m) => m[m.length - 1]!.trim());
    expect(calls.length).toBeGreaterThan(0);
    // a path in the directory (join(this.dir, ...)), the directory itself, or a name read from it (prune: p = join(this.dir, n))
    for (const arg of calls) expect(arg).toMatch(/^(join\(this\.dir|this\.dir$|p$)/);
    expect(src).toMatch(/const p = join\(this\.dir, n\);/);
  });

  it("rootcheck.ts writes only its probe file, exclusively, and removes only probes", () => {
    const src = fs.readFileSync(path.join(SRC, ROOT_CHECK), "utf8");
    const calls = [...src.matchAll(new RegExp(WRITES.source, "g"))].map((m) => m[0].replace(/\s+/g, ""));
    expect(new Set(calls)).toEqual(new Set(["writeFileSync(", "rmSync("]));
    // The one write: a new file (flag wx) named slayer-probe-<random>.json.
    expect(src).toMatch(/const name = `slayer-probe-\$\{id\}\.json`;/);
    expect(src).toMatch(/fs\.writeFileSync\(file, PROBE_JSON\(id\), \{ flag: "wx"/);
    expect([...src.matchAll(/fs\.writeFileSync\(/g)]).toHaveLength(1);
    // Removals: the probe files it wrote (pending / file) and stale ones that pass isProbeFilename.
    for (const m of src.matchAll(/fs\.rmSync\(([^,]+),/g)) expect(["f", "abs", "file"]).toContain(m[1].trim());
    expect(src).toMatch(/if \(isProbeFilename\(f\) && !pending\.has\(abs\)\) fs\.rmSync\(abs/);
  });

  it("only run.ts starts processes, without a shell", () => {
    const src = fs.readFileSync(path.join(SRC, RUNNER), "utf8");
    expect(WRITES.test(src)).toBe(false);
    expect(src).not.toMatch(/shell:\s*true/);
    expect(src).toMatch(/shell:\s*false/);
    // child_process gives it spawn only (no exec, execFile with a shell, or the sync forms), and no other module imports it.
    expect(src).toMatch(/import \{ spawn \} from "node:child_process";/);
    const importers = fs.readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && /from\s+"(?:node:)?child_process"/.test(fs.readFileSync(path.join(SRC, f), "utf8")));
    expect(importers.sort()).toEqual([RUNNER, "smartmetd.ts"].sort());
  });

  it("git.ts runs only git and the configured gh executable", () => {
    const src = fs.readFileSync(path.join(SRC, GIT), "utf8");
    expect(WRITES.test(src)).toBe(false);
    const spawned = [...src.matchAll(/(?<!function )\b(?:runCommand|runProcess)\(\s*([^,]+),/g)].map((m) => m[1].trim());
    expect(new Set(spawned)).toEqual(new Set(["cmd", '"git"', "gh"]));
    // Never a force, reset, rebase, clean, branch deletion or config change.
    expect(src).not.toMatch(/"--force|"-f"|"reset"|"rebase"|"clean"|"-D"|"--delete"|"config"/);
  });

  it("lint.ts runs fixed tools and writes only below its own temporary directory", () => {
    const src = fs.readFileSync(path.join(SRC, LINT), "utf8");
    const spawned = [...src.matchAll(/\brunProcess\(\s*([^,]+),/g)].map((m) => m[1].trim());
    // Executables: the checkout's node_modules/.bin tools by fixed name, xmllint and java.
    expect(new Set(spawned)).toEqual(new Set(["cmd", "exe"]));
    expect(new Set([...src.matchAll(/(?<![.\w])run\(\s*([^,]+),/g)].map((m) => m[1].trim()))).toEqual(new Set(['"xmllint"', '"java"']));
    expect(new Set([...src.matchAll(/nodeTool\(\s*("[a-z]+")/g)].map((m) => m[1]))).toEqual(new Set(['"eslint"', '"stylelint"']));
    expect(src).toMatch(/const exe = bin\(name\)/);
    // Every write call is one of these, and the directory comes from mkdtemp below os.tmpdir().
    const calls = new Set([...src.matchAll(new RegExp(WRITES.source, "g"))].map((m) => m[1] + (m[2] ?? "")));
    expect([...calls].sort()).toEqual(["mkdirSync", "mkdtempSync", "rmSync", "writeFileSync"]);
    expect(src).toMatch(/mkdtempSync\(path\.join\(os\.tmpdir\(\)/);
    expect(src).not.toMatch(/(writeFileSync|mkdirSync|rmSync)\([^)]*co\.path/);
  });
});
