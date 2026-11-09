import type { IssueCode, JsonPath, JsonValue } from "../types.js";
import type { ResolvedProduct } from "../resolve/product.js";
import { toJson, type RNode, type RObject } from "../resolve/rnode.js";
import { compareBytes } from "../util/compare.js";
import { collectViewLayers, lacksLayerType, styleKeyOf } from "../validate/style-match.js";
import { asString } from "../util/strings.js";

export interface StyleOverride {
  qid?: string;
  tag?: string;
  /** path of the style layer in the resolved product */
  path: JsonPath;
  /** path of the matched base (view) layer */
  matches?: JsonPath;
  issue?: IssueCode;
}
export interface StyleInfo {
  name: string;
  title?: JsonValue;
  overrides: StyleOverride[];
}

const isObj = (n: RNode | undefined): n is RObject => n?.kind === "object";

/**
 * The styles of a resolved wms product with each style layer matched to its base view layer by
 * qid (R24, StyleSelection.cpp). An override without qid is a tag insertion (kept, never matched);
 * one with neither is ignored. `style-qid-unmatched`: no view layer has the qid; `style-aborted`:
 * the server stops applying the style at an earlier view layer without layer_type, so this
 * override is skipped.
 */
export function styleModel(resolved: ResolvedProduct): { styles: StyleInfo[] } {
  const root = resolved.root;
  const out: StyleInfo[] = [];
  if (!isObj(root)) return { styles: out };
  const styles = root.entries.get("styles");
  if (styles?.kind !== "array") return { styles: out };
  const viewL = collectViewLayers(root, (l) => styleKeyOf(l));
  const viewKeys = [...viewL.keys()].sort(compareBytes);

  styles.items.forEach((style, si) => {
    if (!isObj(style)) return;
    const title = style.entries.get("title");
    const info: StyleInfo = { name: asString(style.entries.get("name")) ?? "", overrides: [] };
    if (title !== undefined && !(title.kind === "scalar" && title.value === null)) info.title = toJson(title);
    out.push(info);
    const layers = style.entries.get("layers");
    if (layers?.kind !== "array") return;

    const firstOfKey = new Map<string, number>();
    layers.items.forEach((l, i) => {
      if (isObj(l)) {
        const k = styleKeyOf(l);
        if (k !== "" && !firstOfKey.has(k)) firstOfKey.set(k, i);
      }
    });
    // handleStyles walks the matched view qids in sorted order and stops at the first without layer_type.
    const matched = viewKeys.filter((k) => firstOfKey.has(k));
    const abortAt = matched.findIndex((k) => lacksLayerType(viewL.get(k)!.layer));
    const aborted = new Set(abortAt < 0 ? [] : matched.slice(abortAt));

    layers.items.forEach((l, i) => {
      if (!isObj(l)) return;
      const path: JsonPath = ["styles", si, "layers", i];
      const qid = styleKeyOf(l);
      if (qid === "") {
        const tag = l.entries.get("tag");
        if (tag !== undefined) {
          const t = asString(tag);
          if (t !== undefined && t !== "") info.overrides.push({ tag: t, path });
        }
        return;
      }
      const view = viewL.get(qid);
      if (view === undefined) {
        info.overrides.push({ qid, path, issue: "style-qid-unmatched" });
        return;
      }
      const o: StyleOverride = { qid, path, matches: view.path };
      if (aborted.has(qid)) o.issue = "style-aborted";
      info.overrides.push(o);
    });
  });
  return { styles: out };
}
