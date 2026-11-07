import type { Issue, JsonValue, Origin } from "../types.js";
import { compareBytes } from "../util/compare.js";
import { layersDir, rootDir, type Checkout, type ProductRef } from "../tree/tree.js";
import { dereference, loadJsonFile, preprocess, type PreprocessContext } from "../resolve/preprocess.js";
import { dedupeIssues, withLines } from "../util/issues.js";
import { cloneNode, toJson, type RNode, type RObject } from "../resolve/rnode.js";
import { asciiLower, collectQids, expand, replaceReferences, splitPath, type SubstituteOptions, type Substitutions } from "../resolve/substitute.js";

export interface VariantResult {
  /** index in the `variants` array; 0 for a product without variants */
  index: number;
  /** the WMS layer name; undefined for a variant without a usable name */
  name?: string;
  title?: JsonValue;
  /** the resolved product of this layer; undefined when it could not be built */
  root?: RNode;
  issues: Issue[];
}

export interface WmsLayers {
  product: ProductRef;
  /** the product file has a non-null `variants` member */
  hasVariants: boolean;
  layers: VariantResult[];
  /** issues of the product as a whole (unreadable file, `variants` not an array) */
  issues: Issue[];
}

/**
 * Port of LayerFactory::createLayers: the WMS layers a product file publishes. Without
 * `variants` the product is one layer named `p.layerName` (preprocess + dereference, then the
 * qid check of GetMap's final expand; no substitutions). With `variants` each element is one
 * layer: `name` and `title` are taken out, `title` replaces the top-level title of a fresh copy of the product, all other members are
 * substitutions applied in the two phases (replaceReferences → preprocess → dereference →
 * expand), case-insensitively as the server calls them.
 *
 * In the server a structural error (an element that is not an object, no name, no title) or a
 * failure while resolving a variant throws out of createLayers, so the whole product file
 * publishes no layers; only a failure while building the layer from the resolved JSON is skipped
 * silently. Every variant is analysed here regardless, and each failing one gets `variant-failed`.
 */
export function expandWmsLayers(co: Checkout, p: ProductRef, opts: { onInclude?: (file: string) => void } = {}): WmsLayers {
  const productIssues: Issue[] = [];
  const out: WmsLayers = { product: p, hasVariants: false, layers: [], issues: productIssues };
  const raw = loadJsonFile(co.fs, p.file, productIssues);
  if (raw === undefined) return out;

  // LayerFactory builds customer_layers_dir without a trailing slash.
  const ctx: PreprocessContext = {
    fs: co.fs,
    rootPath: rootDir(co, p.root),
    layersPath: layersDir(co, p.root, p.customer),
    onInclude: opts.onInclude,
  };

  // remove(root, "variants"): an explicit null is the same as absent.
  const variantsNode = raw.kind === "object" ? raw.entries.get("variants") : undefined;
  if (raw.kind === "object") raw.entries.delete("variants");

  if (variantsNode === undefined || (variantsNode.kind === "scalar" && variantsNode.value === null)) {
    const issues: Issue[] = [];
    let root = preprocess(raw, ctx, issues);
    root = dereference(root, issues);
    // GetMap (wms/Handler.cpp wmsPreprocessJSON) always ends with Spine::JSON::expand(json,
    // params, "", false), whose collect_qids throws on an invalid qid even without substitutions.
    collectQids(root, issues, false);
    const title = root.kind === "object" ? root.entries.get("title") : undefined;
    out.layers.push({
      index: 0,
      name: p.layerName,
      ...(title !== undefined ? { title: toJson(title) } : {}),
      root,
      issues: withLines(dedupeIssues(issues), co.fs),
    });
    return out;
  }

  out.hasVariants = true;
  if (variantsNode.kind !== "array") {
    productIssues.push({
      severity: "error",
      code: "variants-not-array",
      message: `WMS layer ${p.layerName ?? p.name}: the variants setting must be a JSON array; the server publishes no layers from this file`,
      file: p.file,
      path: ["variants"],
    });
    return out;
  }

  variantsNode.items.forEach((v, index) => out.layers.push(expandVariant(raw, v, index, p.file, ctx)));
  for (const l of out.layers) withLines(l.issues, co.fs);
  return out;
}

function expandVariant(raw: RNode, v: RNode, index: number, file: string, ctx: PreprocessContext): VariantResult {
  const issues: Issue[] = [];
  const result: VariantResult = { index, issues };
  const at = (...rest: (string | number)[]) => ({ file, path: ["variants", index, ...rest] });
  let label = `#${index}`;
  const finish = () => {
    result.issues = dedupeIssues(issues);
    if (result.issues.some((i) => i.severity === "error")) {
      result.issues.push({
        severity: "error",
        code: "variant-failed",
        message:
          `Variant ${label} fails: the server then rejects the whole product file and publishes none of its layers` +
          ` (the server logs 'Failed to parse configuration!' for this file once)`,
        ...at(),
      });
    }
    return result;
  };

  if (v.kind !== "object") {
    issues.push({
      severity: "error",
      code: "variant-not-object",
      message: `Variant ${label} must be a JSON object`,
      ...at(),
    });
    return finish();
  }

  // remove_string: Json::Value::asString() of the member; an array or object makes it throw.
  const name = asString(v.entries.get("name"));
  if (name === undefined || name === "") {
    issues.push({
      severity: "error",
      code: "variant-no-name",
      message:
        name === undefined
          ? `Variant ${label}: name must be a string (the server throws)`
          : `Variant ${label} must have a non-empty "name"`,
      ...at(),
    });
  } else {
    result.name = name;
    label = `"${name}"`;
  }

  const titleNode = v.entries.get("title");
  const hasTitle = titleNode !== undefined && !(titleNode.kind === "scalar" && titleNode.value === null);
  if (hasTitle) {
    result.title = toJson(titleNode);
  } else {
    issues.push({
      severity: "error",
      code: "variant-no-title",
      message: `Variant ${label} must have a "title"`,
      ...at(),
    });
  }

  const subs: Substitutions = new Map();
  for (const [k, x] of v.entries) if (k !== "name" && k !== "title") subs.set(k, toJson(x));

  let root = cloneNode(raw);
  if (hasTitle && root.kind === "object") root.entries.set("title", cloneNode(titleNode));

  const opts: SubstituteOptions = {
    keyOrigin: (key) => at(key),
    // R2b: a qid-addressed key whose first missing component is a near-miss of an existing
    // member at that level; the server would silently create the misspelt member.
    onStore: (key, qid, target, path) => {
      if (qid === undefined) return;
      const miss = nearMiss(target, path);
      if (miss === undefined) return;
      issues.push({
        severity: "warning",
        code: "variant-key-unmatched",
        message:
          `Variant ${label}: key '${key}' sets '${miss.missing}', which does not exist below qid '${qid}': ` +
          `did you mean '${miss.suggestion}'? The server would create '${miss.missing}' as a new setting`,
        ...at(key),
      });
    },
  };
  const origin: Origin = at();
  replaceReferences(root, subs, origin, issues, opts);
  root = preprocess(root, ctx, issues);
  root = dereference(root, issues);
  expand(root, subs, origin, issues, opts);
  result.root = root;
  return finish();
}

/**
 * Json::Value::asString(): null or absent → "", strings as is, booleans "true"/"false", numbers
 * formatted; undefined where jsoncpp throws (array, object). jsoncpp keeps integers and reals
 * apart, JSON.parse does not: an integral number is printed as an integer ("3", where a real
 * 3.0 would give "3.0"), other numbers with 17 significant digits and trailing zeros removed
 * ("%.17g" as jsoncpp's valueToString; exponent notation may differ in form).
 */
export function asString(n: RNode | undefined): string | undefined {
  if (n === undefined) return "";
  if (n.kind !== "scalar") return undefined;
  const v = n.value;
  if (v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Number.isInteger(v)) return String(v);
  return v.toPrecision(17).replace(/(\.\d*?)0+(?=$|e)/, "$1").replace(/\.(?=$|e)/, ".0");
}

/**
 * Walk `path` below `target` as store_value splits it. At the first missing component, look for
 * a near-miss among the members of the object at that level: equal but for ASCII case, or a
 * Levenshtein distance of at most 2 when both names have at least 4 characters. Undefined when
 * nothing is missing, a non-object is in the way, or no member is close enough.
 */
function nearMiss(target: RNode, path: string): { missing: string; suggestion: string } | undefined {
  const parts = splitPath(path);
  const keys = parts.length === 1 ? [path] : parts;
  let cur: RNode = target;
  for (const k of keys) {
    if (cur.kind !== "object") return undefined;
    const next = (cur as RObject).entries.get(k);
    if (next === undefined) {
      const suggestion = closest(k, [...(cur as RObject).entries.keys()]);
      return suggestion === undefined ? undefined : { missing: k, suggestion };
    }
    cur = next;
  }
  return undefined;
}

function closest(name: string, members: string[]): string | undefined {
  const lower = asciiLower(name);
  let best: { m: string; d: number } | undefined;
  for (const m of members.sort(compareBytes)) {
    if (m === name) continue;
    const d =
      asciiLower(m) === lower ? 0 : m.length >= 4 && name.length >= 4 ? levenshtein(m, name) : Infinity;
    if (d <= 2 && (best === undefined || d < best.d)) best = { m, d };
  }
  return best?.m;
}

function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
