import type { Issue, JsonValue, Origin } from "../types.js";
import { compareBytes } from "../util/compare.js";
import { issueAt } from "../util/issues.js";
import { fromJson, sortedKeys, type RNode, type RObject } from "./rnode.js";

/**
 * Substitutions by setting name. The server holds them in std::map<std::string, Json::Value>,
 * so they are applied in UTF-8 byte order of the key as given (not lower-cased), whatever the
 * insertion order of this Map.
 */
export type Substitutions = Map<string, JsonValue>;

export interface SubstituteOptions {
  /** theCaseIsInsensitive; defaults to true as in spine Json.h. Plugin stage 5 passes false. */
  caseInsensitive?: boolean;
  /** Origin for the issues and stored nodes of one key; defaults to the `origin` argument. */
  keyOrigin?: (key: string) => Origin;
  /**
   * Called just before a key's value is stored, with the qid it addresses (undefined for a
   * top-level key), the object it is stored into and the path below that object (lower-cased
   * when case-insensitive), as store_value receives them.
   */
  onStore?: (key: string, qid: string | undefined, target: RNode, path: string) => void;
}

/** Fmi::ascii_tolower: only A–Z are lower-cased. */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

/** is_reference (spine/Json.cpp): a string starting with "ref:" or "json:". */
export function isReference(v: JsonValue): boolean {
  return typeof v === "string" && (v.startsWith("ref:") || v.startsWith("json:"));
}

/**
 * boost::split(out, path, is_any_of("."), token_compress_on): runs of dots are one separator,
 * but a leading or trailing dot still yields an empty first or last token; "" yields [""].
 */
export function splitPath(path: string): string[] {
  return path.split(/\.+/);
}

/**
 * Port of collect_qids (spine/Json.cpp): pre-order walk (an object registers its qid before its
 * members are walked), arrays in index order, members in sorted order; later registrations
 * overwrite earlier ones. The server throws on an invalid qid; here it is reported as
 * `qid-invalid` and only that qid is skipped.
 */
export function collectQids(n: RNode, issues: Issue[], caseInsensitive = true): Map<string, RObject> {
  const qids = new Map<string, RObject>();
  const walk = (x: RNode) => {
    if (x.kind === "array") {
      for (const c of x.items) walk(c);
    } else if (x.kind === "object") {
      const q = x.entries.get("qid");
      if (q !== undefined) {
        const why =
          q.kind !== "scalar" || typeof q.value !== "string"
            ? "The 'qid' value must be a string"
            : q.value === ""
              ? "The 'qid' value must not be empty"
              : q.value.includes(".")
                ? "The 'qid' value must not contain dots"
                : undefined;
        if (why !== undefined) {
          issues.push({ severity: "error", code: "qid-invalid", message: why, ...issueAt(q) });
        } else {
          const id = (q as { value: string }).value;
          qids.set(caseInsensitive ? asciiLower(id) : id, x);
        }
      }
      for (const k of sortedKeys(x)) walk(x.entries.get(k)!);
    }
  };
  walk(n);
  return qids;
}

/** Replace references and includes given as substitutions (json: and ref: values only). */
export function replaceReferences(
  n: RNode,
  subs: Substitutions,
  origin: Origin,
  issues: Issue[],
  opts: SubstituteOptions = {},
): void {
  replaceFromJsonMap(n, subs, origin, issues, opts, true);
}

/** Apply the substitutions whose values are not json: or ref: references. */
export function expand(n: RNode, subs: Substitutions, origin: Origin, issues: Issue[], opts: SubstituteOptions = {}): void {
  replaceFromJsonMap(n, subs, origin, issues, opts, false);
}

/** extract_qid: the part until the first dot. */
const extractQid = (name: string) => {
  const i = name.indexOf(".");
  return i < 0 ? name : name.slice(0, i);
};

function replaceFromJsonMap(
  root: RNode,
  subs: Substitutions,
  origin: Origin,
  issues: Issue[],
  opts: SubstituteOptions,
  references: boolean,
): void {
  const caseInsensitive = opts.caseInsensitive ?? true;
  const qids = collectQids(root, issues, caseInsensitive);
  for (const key of [...subs.keys()].sort(compareBytes)) {
    const value = subs.get(key)!;
    if (isReference(value) !== references) continue;
    const keyOrigin = opts.keyOrigin?.(key) ?? origin;
    const where = { file: keyOrigin.file, path: [...keyOrigin.path] };
    const name = caseInsensitive ? asciiLower(key) : key;
    const qid = extractQid(name);
    let target: RNode = root;
    let path = name;
    const q = qids.get(qid);
    if (q !== undefined) {
      if (qid === name) {
        issues.push({
          severity: "error",
          code: "subst-matches-qid",
          message: `Substitution '${key}' cannot match qid '${qid}' exactly`,
          ...where,
        });
        continue;
      }
      target = q;
      path = name.slice(qid.length + 1);
    }
    opts.onStore?.(key, q === undefined ? undefined : qid, target, path);
    if (!storeValue(target, path, value, keyOrigin)) {
      issues.push({
        severity: "error",
        code: "subst-not-object",
        message: `Substitution '${key}' passes through a value that is not an object`,
        ...where,
      });
    }
  }
}

const viaSubst = (o: Origin): Origin => ({ ...o, path: [...o.path], via: "substitution" });

function markSubst(n: RNode): RNode {
  n.origin = viaSubst(n.origin);
  if (n.kind === "array") n.items.forEach(markSubst);
  else if (n.kind === "object") n.entries.forEach(markSubst);
  return n;
}

/**
 * Make `n` a usable container as jsoncpp's non-const operator[](key) does: an object is kept,
 * null becomes an empty object in place, anything else throws in jsoncpp (undefined here).
 */
function container(n: RNode, origin: Origin): RObject | undefined {
  if (n.kind === "object") return n;
  if (n.kind === "scalar" && n.value === null) {
    const o = n as unknown as { kind: string; value?: unknown; entries: Map<string, RNode>; origin: Origin };
    delete o.value;
    o.kind = "object";
    o.entries = new Map();
    o.origin = viaSubst(origin);
    return n as unknown as RObject;
  }
  return undefined;
}

/**
 * Port of store_value: split the path as boost does; with one component the whole path is the
 * key, otherwise walk creating missing members as objects and set the last. Returns false where
 * jsoncpp would throw (a container on the path that is neither an object nor null); nothing
 * has been changed then, since a throw can only occur before any member is created.
 */
function storeValue(target: RNode, path: string, value: JsonValue, origin: Origin): boolean {
  const parts = splitPath(path);
  const walk = parts.length === 1 ? [] : parts.slice(0, -1);
  const last = parts.length === 1 ? path : parts[parts.length - 1];
  // Check first so that a failure leaves the tree untouched (null → object conversion included).
  let probe: RNode | undefined = target;
  for (const c of walk) {
    if (probe === undefined) break;
    if (probe.kind !== "object" && !(probe.kind === "scalar" && probe.value === null)) return false;
    probe = probe.kind === "object" ? probe.entries.get(c) : undefined;
  }
  if (probe !== undefined && probe.kind !== "object" && !(probe.kind === "scalar" && probe.value === null)) return false;

  let cur = container(target, origin)!;
  for (const c of walk) {
    let next = cur.entries.get(c);
    if (next === undefined) {
      next = { kind: "object", entries: new Map(), origin: viaSubst(origin) };
      cur.entries.set(c, next);
    }
    cur = container(next, origin)!;
  }
  cur.entries.set(last, markSubst(fromJson(value, origin)));
  return true;
}
