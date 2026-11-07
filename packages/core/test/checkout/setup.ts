import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { Node } from "jsonc-parser";
import type { JsonPath, JsonValue } from "../../src/types.js";

export const SKIP_MESSAGE = "WMS_CONF not set: whole-checkout tests skipped";

/** Directories of the checkout the tests read; lint configs copied beside them. */
const ROOTS = ["wms", "dali", "csection", "resources"];
const CONFIGS = [".eslintrc.json", ".eslintignore", ".stylelintrc.json", "package.json", "validate-xml.sh", "validate-svg.sh"];

/**
 * Symlinks under the roots that could lead out of the copy. The copy keeps link targets
 * verbatim, so a link with an absolute target, or one resolving outside the copied roots, would
 * still point into $WMS_CONF (or elsewhere) and an edited file could be written through it.
 */
export function escapingSymlinks(src: string): string[] {
  const roots = ROOTS.map((r) => path.join(src, r));
  const realRoots = roots.filter((r) => fs.existsSync(r)).map((r) => fs.realpathSync(r));
  const inside = (p: string, bases: string[]) => bases.some((b) => p === b || p.startsWith(b + path.sep));
  const bad: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) {
        const target = fs.readlinkSync(p);
        const lexical = path.resolve(d, target);
        const real = fs.existsSync(p) ? fs.realpathSync(p) : undefined;
        if (path.isAbsolute(target) || !inside(lexical, roots) || (real !== undefined && !inside(real, realRoots))) {
          bad.push(`${path.relative(src, p)} -> ${target}`);
        }
      } else if (e.isDirectory()) walk(p);
    }
  };
  for (const r of roots) if (fs.existsSync(r)) walk(r);
  return bad;
}

/**
 * Copy $WMS_CONF/{wms,dali,csection,resources} plus its lint configuration to a fresh temp
 * directory and symlink its node_modules. Returns undefined when WMS_CONF is unset. The
 * checkout itself is only read; a checkout with symlinks leading out of the copied roots is
 * refused, and a failed copy is removed.
 */
export function copyCheckout(): string | undefined {
  const src = process.env.WMS_CONF;
  if (!src) return undefined;
  const escaping = escapingSymlinks(src);
  if (escaping.length > 0) {
    throw new Error(
      `refusing to copy ${src}: these symlinks have absolute targets or lead outside wms/dali/csection/resources, ` +
        `so edits in the copy could reach the checkout:\n  ${escaping.join("\n  ")}`,
    );
  }
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), "wms-conf-copy-"));
  try {
    for (const r of ROOTS) {
      if (fs.existsSync(path.join(src, r))) fs.cpSync(path.join(src, r), path.join(dst, r), { recursive: true, verbatimSymlinks: true });
    }
    for (const c of CONFIGS) {
      if (fs.existsSync(path.join(src, c))) fs.copyFileSync(path.join(src, c), path.join(dst, c));
    }
    if (fs.existsSync(path.join(src, "node_modules"))) fs.symlinkSync(path.join(src, "node_modules"), path.join(dst, "node_modules"));
  } catch (e) {
    fs.rmSync(dst, { recursive: true, force: true });
    throw e;
  }
  return dst;
}

export function removeCopy(dir: string | undefined): void {
  if (dir !== undefined && dir.startsWith(os.tmpdir())) fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * A describe block over a fresh copy of the checkout, or a skipped suite named SKIP_MESSAGE
 * when WMS_CONF is unset. `dir()` returns the copy's path inside tests.
 */
export function checkoutSuite(name: string, body: (dir: () => string) => void): void {
  if (!process.env.WMS_CONF) {
    describe.skip(SKIP_MESSAGE, () => {
      it(name, () => {});
    });
    return;
  }
  describe(name, () => {
    let copy: string | undefined;
    beforeAll(() => {
      copy = copyCheckout();
    });
    afterAll(() => removeCopy(copy));
    body(() => {
      if (copy === undefined) throw new Error("checkout copy missing");
      return copy;
    });
  });
}

/**
 * Files below dir, filtered, sorted by byte order. Directory symlinks are followed (like
 * `find -L`) unless followDirLinks is false (like the server's recursive_directory_iterator);
 * file symlinks are always listed.
 */
export function listFiles(dir: string, keep: (name: string) => boolean, followDirLinks = true): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const isDir = e.isDirectory() || (e.isSymbolicLink() && fs.statSync(p, { throwIfNoEntry: false })?.isDirectory());
      if (isDir) {
        if (followDirLinks || !e.isSymbolicLink()) walk(p);
      } else if (keep(e.name)) out.push(p);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** All files with the extension under the copied roots. */
export function dataFiles(copy: string, ext: string): string[] {
  return ROOTS.flatMap((r) => listFiles(path.join(copy, r), (n) => n.endsWith(ext)));
}

/** Deterministic sample: every k-th item of the sorted list, at most n items. */
export function sample<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items;
  const k = Math.floor(items.length / n);
  return Array.from({ length: n }, (_, i) => items[i * k]);
}

/** Path relative to the copy, for failure reports. */
export const rel = (copy: string, f: string) => path.relative(copy, f);

export interface Leaf {
  path: JsonPath;
  node: Node;
  /** some key on the path occurs more than once in its object */
  viaDuplicateKey: boolean;
}

/** Every scalar leaf of a jsonc-parser tree, in document order. */
export function scalarLeaves(tree: Node): Leaf[] {
  const out: Leaf[] = [];
  const walk = (n: Node, p: JsonPath, dup: boolean) => {
    if (n.type === "object") {
      const props = n.children ?? [];
      const counts = new Map<string, number>();
      for (const pr of props) counts.set(pr.children![0].value, (counts.get(pr.children![0].value) ?? 0) + 1);
      for (const pr of props) {
        const k = pr.children![0].value as string;
        if (pr.children![1]) walk(pr.children![1], [...p, k], dup || counts.get(k)! > 1);
      }
    } else if (n.type === "array") {
      (n.children ?? []).forEach((c, i) => walk(c, [...p, i], dup));
    } else out.push({ path: p, node: n, viaDuplicateKey: dup });
  };
  walk(tree, [], false);
  return out;
}

/** Every container node (with its path) in document order, pre-order. */
export function containers(tree: Node): { path: JsonPath; node: Node; viaDuplicateKey: boolean }[] {
  const out: { path: JsonPath; node: Node; viaDuplicateKey: boolean }[] = [];
  const walk = (n: Node, p: JsonPath, dup: boolean) => {
    if (n.type !== "object" && n.type !== "array") return;
    out.push({ path: p, node: n, viaDuplicateKey: dup });
    if (n.type === "object") {
      const props = n.children ?? [];
      const counts = new Map<string, number>();
      for (const pr of props) counts.set(pr.children![0].value, (counts.get(pr.children![0].value) ?? 0) + 1);
      for (const pr of props) {
        const k = pr.children![0].value as string;
        if (pr.children![1]) walk(pr.children![1], [...p, k], dup || counts.get(k)! > 1);
      }
    } else (n.children ?? []).forEach((c, i) => walk(c, [...p, i], dup));
  };
  walk(tree, [], false);
  return out;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as never)[k], (b as never)[k]));
}

/** Value at a path of a plain JSON value. */
export function getAt(v: JsonValue, p: JsonPath): JsonValue | undefined {
  let cur: JsonValue | undefined = v;
  for (const s of p) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, JsonValue>)[s];
  }
  return cur;
}

/** Problem count per absolute file path, from one linter run over all files. */
export type LintCounts = Map<string, number>;

/** Run the checkout's own eslint over files (JSON output). Fails loudly if eslint is unavailable. */
export function eslintCounts(cwd: string, files: string[]): LintCounts {
  const r = spawnSync("npx", ["--no-install", "eslint", "--no-eslintrc", "-c", ".eslintrc.json", "--ignore-path", ".eslintignore", "--format", "json", ...files], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  // eslint: 0 = no problems, 1 = problems found, 2 = configuration or internal error
  if (r.error || (r.status !== 0 && r.status !== 1)) {
    throw new Error(`eslint is unavailable or failed in ${cwd} (status ${r.status}): ${r.error?.message ?? r.stderr}`);
  }
  const out: { filePath: string; errorCount: number; warningCount: number; fatalErrorCount?: number }[] = JSON.parse(r.stdout);
  const counts: LintCounts = new Map();
  for (const f of out) counts.set(f.filePath, f.errorCount + f.warningCount);
  for (const f of files) if (!counts.has(path.resolve(cwd, f))) throw new Error(`eslint reported nothing for ${f}`);
  return counts;
}

/** Run the checkout's own stylelint over files (JSON output). Fails loudly if stylelint is unavailable. */
export function stylelintCounts(cwd: string, files: string[]): LintCounts {
  const r = spawnSync("npx", ["--no-install", "stylelint", "--config", ".stylelintrc.json", "--formatter", "json", ...files], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  // stylelint 15: 0 = clean, 2 = lint problems; anything else (1 fatal, 78 config) is a failure.
  if (r.error || (r.status !== 0 && r.status !== 2)) {
    throw new Error(`stylelint is unavailable or failed in ${cwd} (status ${r.status}): ${r.error?.message ?? r.stderr}`);
  }
  // The JSON report goes to stdout in stylelint 15 (stderr in 16); accept either.
  const text = r.stdout.trim() || r.stderr.trim();
  const out: { source: string; warnings: unknown[]; parseErrors?: unknown[] }[] = JSON.parse(text);
  const counts: LintCounts = new Map();
  for (const f of out) counts.set(f.source, f.warnings.length + (f.parseErrors?.length ?? 0));
  for (const f of files) if (!counts.has(path.resolve(cwd, f))) throw new Error(`stylelint reported nothing for ${f}`);
  return counts;
}
