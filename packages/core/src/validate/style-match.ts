import type { JsonPath } from "../types.js";
import type { RNode, RObject } from "../resolve/rnode.js";
import { asString } from "../util/strings.js";

const isObj = (n: RNode | undefined): n is RObject => n?.kind === "object";

/**
 * getKey (StyleSelection.cpp): qid.asString(), "" when absent or null. An object or array qid
 * makes asString throw: `onInvalid` is called with the qid node and "" is returned.
 */
export function styleKeyOf(layer: RObject, onInvalid?: (qid: RNode) => void): string {
  const q = layer.entries.get("qid");
  if (q === undefined || (q.kind === "scalar" && q.value === null)) return "";
  const key = asString(q);
  if (key === undefined) onInvalid?.(q);
  return key ?? "";
}

export interface ViewLayer {
  layer: RObject;
  /** structural path in the resolved product, e.g. ["views", 0, "layers", 2] */
  path: JsonPath;
}

/** collect_views: view layers of `views[].layers`, recursively, keyed by qid; first registration wins. */
export function collectViewLayers(root: RObject, keyOf: (l: RObject) => string): Map<string, ViewLayer> {
  const out = new Map<string, ViewLayer>();
  const add = (l: RNode, path: JsonPath) => {
    if (!isObj(l)) return;
    const key = keyOf(l);
    if (key !== "" && !out.has(key)) out.set(key, { layer: l, path });
    const sub = l.entries.get("layers");
    if (sub?.kind === "array") sub.items.forEach((x, i) => add(x, [...path, "layers", i]));
  };
  const views = root.entries.get("views");
  if (views?.kind === "array")
    views.items.forEach((v, vi) => {
      const ls = isObj(v) ? v.entries.get("layers") : undefined;
      if (ls?.kind === "array") ls.items.forEach((x, i) => add(x, ["views", vi, "layers", i]));
    });
  return out;
}

/** Index in `matched` (sorted matched view qids) where handleStyles stops: the first view layer without layer_type; -1 when none. */
export function abortIndex(matched: string[], viewOf: (qid: string) => RObject): number {
  return matched.findIndex((k) => {
    const t = viewOf(k).entries.get("layer_type");
    return t === undefined || (t.kind === "scalar" && t.value === null);
  });
}
