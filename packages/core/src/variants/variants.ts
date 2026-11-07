import type { Issue, JsonValue, Origin } from "../types.js";
import { layersDir, rootDir, type Checkout, type ProductRef } from "../tree/tree.js";
import { dereference, loadJsonFile, preprocess, type PreprocessContext } from "../resolve/preprocess.js";
import { dedupeIssues } from "../resolve/product.js";
import { cloneNode, toJson, type RNode, type RObject } from "../resolve/rnode.js";
import { expand, replaceReferences, splitPath, type SubstituteOptions, type Substitutions } from "../resolve/substitute.js";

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
 * `variants` the product is one layer named `p.layerName` (preprocess + dereference, no
 * substitutions). With `variants` each element is one layer: `name` and `title` are taken out,
 * `title` replaces the top-level title of a fresh copy of the product, all other members are
 * substitutions applied in the two phases (replaceReferences → preprocess → dereference →
 * expand), case-insensitively as the server calls them.
 *
 * In the server a structural error (an element that is not an object, no name, no title) or a
 * failure while resolving a variant throws out of createLayers, so the whole product file
 * publishes no layers; only a failure while building the layer from the resolved JSON is skipped
 * silently. Every variant is analysed here regardless, and each failing one gets `variant-failed`.
 */
export function expandWmsLayers(co: Checkout, p: ProductRef): WmsLayers {
  const productIssues: Issue[] = [];
  const out: WmsLayers = { product: p, hasVariants: false, layers: [], issues: productIssues };
  const raw = loadJsonFile(co.fs, p.file, productIssues);
  if (raw === undefined) return out;

  // LayerFactory builds customer_layers_dir without a trailing slash.
  const ctx: PreprocessContext = {
    fs: co.fs,
    rootPath: rootDir(co, p.root),
    layersPath: layersDir(co, p.root, p.customer),
  };

  // remove(root, "variants"): an explicit null is the same as absent.
  const variantsNode = raw.kind === "object" ? raw.entries.get("variants") : undefined;
  if (raw.kind === "object") raw.entries.delete("variants");

  if (variantsNode === undefined || (variantsNode.kind === "scalar" && variantsNode.value === null)) {
    const issues: Issue[] = [];
    let root = preprocess(raw, ctx, issues);
    root = dereference(root, issues);
    const title = root.kind === "object" ? root.entries.get("title") : undefined;
    out.layers.push({
      index: 0,
      name: p.layerName,
      ...(title !== undefined ? { title: toJson(title) } : {}),
      root,
      issues: dedupeIssues(issues),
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
  return out;
}

function expandVariant(raw: RNode, v: RNode, index: number, file: string, ctx: PreprocessContext): VariantResult {
  const issues: Issue[] = [];
  const result: VariantResult = { index, issues };
  const at = (...rest: (string | number)[]) => ({ file, path: ["variants", index, ...rest] });
  const finish = () => {
    const who = result.name !== undefined ? `"${result.name}"` : `#${index}`;
    result.issues = dedupeIssues(issues);
    if (result.issues.some((i) => i.severity === "error")) {
      result.issues.push({
        severity: "error",
        code: "variant-failed",
        message: `Variant ${who} fails: the server then rejects the whole product file and publishes none of its layers`,
        ...at(),
      });
    }
    return result;
  };

  if (v.kind !== "object") {
    issues.push({
      severity: "error",
      code: "variant-not-object",
      message: `Variant #${index} must be a JSON object`,
      ...at(),
    });
    return finish();
  }

  const nameNode = v.entries.get("name");
  if (nameNode?.kind === "scalar" && typeof nameNode.value === "string" && nameNode.value !== "") {
    result.name = nameNode.value;
  } else {
    issues.push({
      severity: "error",
      code: "variant-no-name",
      message: `Variant #${index} must have a non-empty string "name"`,
      ...at(),
    });
  }
  const label = result.name !== undefined ? `"${result.name}"` : `#${index}`;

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
    // R2: only a qid-addressed key whose target member is missing; the server would create it.
    onStore: (key, qid, target, path) => {
      if (qid === undefined) return;
      const missing = missingMember(target, path);
      if (missing === undefined) return;
      issues.push({
        severity: "warning",
        code: "variant-key-unmatched",
        message: `Variant ${label}: key '${key}' has no member '${missing}' in the object with qid '${qid}'; the server would create it`,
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
 * The first missing member on `path` below `target`, split as store_value splits it; undefined
 * when the member exists or a non-object value is in the way (that is `subst-not-object`).
 */
function missingMember(target: RNode, path: string): string | undefined {
  const parts = splitPath(path);
  const keys = parts.length === 1 ? [path] : parts;
  let cur: RNode = target;
  for (let i = 0; i < keys.length; i++) {
    if (cur.kind !== "object") {
      return cur.kind === "scalar" && cur.value === null ? keys.slice(0, i + 1).join(".") : undefined;
    }
    const next = (cur as RObject).entries.get(keys[i]);
    if (next === undefined) return keys.slice(0, i + 1).join(".");
    cur = next;
  }
  return undefined;
}
