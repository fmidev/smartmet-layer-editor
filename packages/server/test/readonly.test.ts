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
/** Runs git (which changes the working tree on a switch or restore) but writes no file itself: it removes untracked files through the writer. */
const GIT = "git.ts";

describe("read-only", () => {
  it("server source writes only in write.ts (and smartmetd.ts, its temp directory)", () => {
    const files = fs.readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
    expect(files).toContain(WRITER);
    const offenders = files.filter((f) => f !== WRITER && f !== TEMP_WRITER && WRITES.test(fs.readFileSync(path.join(SRC, f), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("git.ts runs processes without a shell, from fixed command names", () => {
    const src = fs.readFileSync(path.join(SRC, GIT), "utf8");
    expect(WRITES.test(src)).toBe(false);
    // child_process gives it spawn only (no exec, execFile with a shell, or the sync forms).
    expect([...src.matchAll(/from\s+"(?:node:)?child_process"/g)]).toHaveLength(1);
    expect(src).toMatch(/import \{ spawn \} from "node:child_process";/);
    expect(src).not.toMatch(/shell:\s*true/);
    expect(src).toMatch(/shell:\s*false/);
    // Only git and the configured gh executable are run.
    const spawned = [...src.matchAll(/(?<!function )\b(?:runCommand|spawn)\(\s*([^,]+),/g)].map((m) => m[1].trim());
    expect(new Set(spawned)).toEqual(new Set(["cmd", '"git"', "gh"]));
    // Never a force, reset, rebase, clean, branch deletion or config change.
    expect(src).not.toMatch(/"--force|"-f"|"reset"|"rebase"|"clean"|"-D"|"--delete"|"config"/);
  });
});
