import type { Fs } from "../fs.js";
import type { Issue } from "../types.js";
import { parseJsonDoc } from "../jsondoc/parse.js";
import { resolveJsonInclude } from "./lookup.js";
import { normPath } from "../util/path.js";
import { cloneNode, fromJson, sortedKeys, type RNode } from "./rnode.js";

/**
 * Read and parse a JSON file into an RNode with origin `{file, path: []}`.
 * Returns undefined for a missing or unreadable file (`file-missing` error pushed) or a file
 * with a json-syntax error (issues pushed). Warnings are pushed and the value returned.
 */
export function loadJsonFile(fs: Fs, file: string, issues: Issue[]): RNode | undefined {
  const text = fs.readText(file);
  if (text === undefined) {
    issues.push({ severity: "error", code: "file-missing", message: `File '${file}' is missing or unreadable`, file });
    return undefined;
  }
  const doc = parseJsonDoc(text, file);
  issues.push(...doc.issues);
  if (doc.value === undefined || doc.issues.some((i) => i.code === "json-syntax")) return undefined;
  return fromJson(doc.value, { file, path: [] });
}

export interface PreprocessContext {
  fs: Fs;
  rootPath: string;
  layersPath: string;
  /** called with each included file (clean path) as it is loaded, cycles excluded */
  onInclude?: (file: string) => void;
}

const at = (n: RNode) => ({ file: n.origin.file, path: [...n.origin.path] });

/**
 * Port of JSON::preprocess (spine/Json.cpp): replace `json:<name>` strings by the included
 * file's content, recursively. Mutates in place and returns the (possibly replaced) root.
 * Unlike the server, an include already on the current include chain is reported as
 * `include-cycle` instead of recursing forever.
 */
export function preprocess(n: RNode, ctx: PreprocessContext, issues: Issue[]): RNode {
  const chain = n.origin.file ? [n.origin.file] : [];
  const found: Issue[] = [];
  const out = walkPre(n, ctx, found, chain);
  // A file included several times would report its own issues once per inclusion.
  const seen = new Set<string>();
  for (const i of found) {
    const key = JSON.stringify([i.code, i.file, i.path, i.message]);
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(i);
  }
  return out;
}

function walkPre(n: RNode, ctx: PreprocessContext, issues: Issue[], chain: string[]): RNode {
  if (n.kind === "scalar") {
    if (typeof n.value !== "string" || !n.value.startsWith("json:")) return n;
    const name = n.value.slice(5);
    const found = resolveJsonInclude(ctx.fs, ctx.rootPath, ctx.layersPath, name);
    // The server passes layersPath with a trailing slash, so candidates contain "//"; the
    // lookup keeps the server's strings, origins and the include chain use the clean path.
    const file = found === undefined ? undefined : normPath(found);
    if (file === undefined) {
      issues.push({ severity: "error", code: "include-missing", message: `Included JSON file '${name}' not found`, ...at(n) });
      return n;
    }
    if (chain.includes(file)) {
      issues.push({
        severity: "error",
        code: "include-cycle",
        message: `Include cycle: ${[...chain, file].join(" -> ")}`,
        ...at(n),
      });
      return n;
    }
    ctx.onInclude?.(file);
    const loaded = loadJsonFile(ctx.fs, file, issues);
    if (loaded === undefined) return n;
    loaded.origin = { file, path: [], via: "include" };
    return walkPre(loaded, ctx, issues, [...chain, file]);
  }
  if (n.kind === "array") {
    for (let i = 0; i < n.items.length; i++) n.items[i] = walkPre(n.items[i], ctx, issues, chain);
  } else {
    // Server iterates getMemberNames() (sorted).
    for (const k of sortedKeys(n)) n.entries.set(k, walkPre(n.entries.get(k)!, ctx, issues, chain));
  }
  return n;
}

type PathArg = { kind: "key"; key: string } | { kind: "index"; index: number };

/**
 * Port of jsoncpp Json::Path::makePath (no in-args). `[digits]` is an index (non-digits give
 * index 0 like jsoncpp), `.` and `]` are skipped, `%` (an in-arg placeholder) is skipped,
 * anything else is a key up to the next `.` or `[`.
 */
export function parseJsonPath(path: string): PathArg[] {
  const args: PathArg[] = [];
  let i = 0;
  const end = path.length;
  while (i !== end) {
    const c = path[i];
    if (c === "[") {
      ++i;
      if (path[i] === "%") {
        // addPathInArg with no in-args: nothing is pushed.
      } else {
        let index = 0;
        for (; i !== end && path[i] >= "0" && path[i] <= "9"; ++i) index = (index * 10 + (path.charCodeAt(i) - 48)) >>> 0;
        args.push({ kind: "index", index });
      }
      // jsoncpp: `if (current == end || *++current != ']') invalidPath(...)` — invalidPath is a no-op.
      if (i !== end) ++i;
    } else if (c === "%") {
      ++i;
    } else if (c === "." || c === "]") {
      ++i;
    } else {
      const begin = i;
      while (i !== end && path[i] !== "[" && path[i] !== ".") ++i;
      args.push({ kind: "key", key: path.slice(begin, i) });
    }
  }
  return args;
}

/** Port of Json::Path::resolve: undefined where jsoncpp yields null (missing, wrong type, explicit null). */
export function resolveJsonPath(root: RNode, path: string): RNode | undefined {
  let node: RNode | undefined = root;
  for (const a of parseJsonPath(path)) {
    if (a.kind === "index") {
      if (node.kind !== "array" || a.index >= node.items.length) return undefined;
      node = node.items[a.index];
    } else {
      if (node.kind !== "object") return undefined;
      node = node.entries.get(a.key);
      if (node === undefined) return undefined;
    }
  }
  return node.kind === "scalar" && node.value === null ? undefined : node;
}

/**
 * Port of deref (spine/Json.cpp): replace `ref:<p>` strings by a copy of the node at `"." + p`
 * in the current (partially dereferenced) root. Objects are walked in sorted key order.
 * Replacements are not dereferenced again. Mutates in place and returns the (possibly replaced) root.
 */
export function dereference(n: RNode, issues: Issue[]): RNode {
  const holder = { root: n };
  holder.root = walkDeref(n, holder, issues);
  return holder.root;
}

function walkDeref(n: RNode, holder: { root: RNode }, issues: Issue[]): RNode {
  if (n.kind === "scalar") {
    if (typeof n.value !== "string" || !n.value.startsWith("ref:")) return n;
    const target = resolveJsonPath(holder.root, "." + n.value.slice(4));
    if (target === undefined) {
      issues.push({ severity: "error", code: "ref-missing", message: `Failed to dereference '${n.value}'`, ...at(n) });
      return n;
    }
    const copy = cloneNode(target);
    copy.origin = { ...copy.origin, via: "ref" };
    return copy;
  }
  if (n.kind === "array") {
    for (let i = 0; i < n.items.length; i++) n.items[i] = walkDeref(n.items[i], holder, issues);
  } else {
    for (const k of sortedKeys(n)) n.entries.set(k, walkDeref(n.entries.get(k)!, holder, issues));
  }
  return n;
}
