import type { Issue, JsonValue } from "../types.js";
import { layersDir, rootDir, type Checkout, type ProductRef } from "../tree/tree.js";
import { dereference, loadJsonFile, preprocess } from "./preprocess.js";
import type { RNode } from "./rnode.js";
import { expand, replaceReferences, type Substitutions } from "./substitute.js";

/** Plugin::getProductJson stages: 1 parsed, 2 references substituted, 3 includes, 4 refs, 5 expanded. */
export type Stage = 1 | 2 | 3 | 4 | 5;

export interface ResolvedProduct {
  product: ProductRef;
  /** undefined when the product file is missing or unparseable */
  root?: RNode;
  issues: Issue[];
}

/**
 * Port of Plugin::getProductJson. Stage 2 is case-insensitive (Spine default), stage 5 passes
 * theCaseIsInsensitive = false as the plugin does. Substituted nodes get origin
 * `{file: product file, path: [], via: "substitution"}`.
 */
export function resolveProduct(
  co: Checkout,
  p: ProductRef,
  opts: { stage?: Stage; substitutions?: Substitutions } = {},
): ResolvedProduct {
  const stage = opts.stage ?? 5;
  const found: Issue[] = [];
  const done = (root?: RNode): ResolvedProduct => ({ product: p, root, issues: dedupeIssues(found) });

  let root = loadJsonFile(co.fs, p.file, found);
  if (root === undefined || stage === 1) return done(root);

  const subs = guardUpwardPaths(opts.substitutions ?? new Map(), p.file, found);
  const origin = { file: p.file, path: [] };
  replaceReferences(root, subs, origin, found);
  if (stage === 2) return done(root);

  // The server passes customer_root + "/layers/" (trailing slash included).
  root = preprocess(root, { fs: co.fs, rootPath: rootDir(co, p.root), layersPath: layersDir(co, p.root, p.customer) + "/" }, found);
  if (stage === 3) return done(root);

  root = dereference(root, found);
  if (stage === 4) return done(root);

  expand(root, subs, origin, found, { caseInsensitive: false });
  return done(root);
}

/**
 * Plugin.cpp's traversal guard (R15): a `json:` / `ref:` value containing ".." makes the server
 * throw. A value starting with `"` is first decoded like jsoncpp's Reader (the leading JSON
 * string; what follows it is ignored). The editor reports `subst-upward-path` and drops the key
 * from both phases. Only the query-string path has this guard; variants do not.
 */
function guardUpwardPaths(subs: Substitutions, file: string, issues: Issue[]): Substitutions {
  const out: Substitutions = new Map();
  for (const [key, v] of subs) {
    if (typeof v === "string" && isUpward(decodeQuoted(v))) {
      issues.push({
        severity: "error",
        code: "subst-upward-path",
        message: `Substitution '${key}': relative upward paths are not allowed in includes`,
        file,
        path: [],
      });
    } else {
      out.set(key, v);
    }
  }
  return out;
}

const isUpward = (s: string) => (s.startsWith("json:") || s.startsWith("ref:")) && s.includes("..");

function decodeQuoted(v: string): string {
  if (!v.startsWith('"')) return v;
  const m = /^"(?:[^"\\]|\\.)*"/.exec(v);
  if (m === null) return v;
  try {
    const d: JsonValue = JSON.parse(m[0]);
    return typeof d === "string" ? d : v;
  } catch {
    return v;
  }
}

/** The same issue can be seen at stages 2 and 5 (collect_qids runs in both). */
export function dedupeIssues(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = JSON.stringify([i.code, i.severity, i.file, i.path, i.message]);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
