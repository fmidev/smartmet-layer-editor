// Shared by the opt-in whole-checkout tests that run a real smartmetd: a copy of the checkout and a
// fingerprint of the real one.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Copies the checkout (without .git and node_modules) into a new temp directory; returns it and the copy. */
export function copyCheckout(real: string, prefix: string): { tmp: string; copy: string } {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const copy = path.join(tmp, "conf");
  const r = spawnSync("rsync", ["-a", "--exclude", ".git", "--exclude", "node_modules", `${real}/`, `${copy}/`]);
  if (r.status !== 0) throw new Error(`rsync failed (${r.status}): ${r.stderr}`);
  return { tmp, copy };
}

/** git status --porcelain --ignored of the real checkout. */
export function realStatus(real: string): string {
  return spawnSync("git", ["-C", real, "status", "--porcelain", "--ignored"], { encoding: "utf8" }).stdout;
}

/** A hash over the path and content of every file below dir (not following symlinks). */
export function treeHash(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) h.update(path.relative(dir, p) + "\0").update(fs.readFileSync(p)).update("\0");
    }
  };
  walk(dir);
  return h.digest("hex");
}
